/*
 * SMS HUB — статическая версия (демо-режим целиком в браузере).
 * Весь «бэкенд» (аккаунты, баланс, заказы, платежи, админка) эмулируется
 * в localStorage. Реальных номеров, денег и общей базы между людьми нет.
 */
(function () {
  "use strict";

  // ---------- настройки (аналог .env) ----------
  var CFG = {
    brand: "SMS HUB",
    mark: "S",
    support: "@your_support",
    waitSeconds: 900,
    minTopup: 5,
    maxTopup: 1000,
    mockDelay: [5, 12],           // через сколько секунд «приходит» SMS
    adminLogin: "admin",
    adminPassword: "admin12345",  // демо-пароль админа
    defaultMarkup: 50,
    defaultMinMargin: 2           // центы
  };
  var DEMO = [
    ["Telegram", 150], ["WhatsApp", 120], ["Google", 80], ["VK", 60],
    ["Discord", 90], ["TikTok", 100], ["Instagram", 140], ["X (Twitter)", 130],
    ["Uber", 110], ["Steam", 70], ["Avito", 50], ["Yandex", 30]
  ];
  var LABELS = {
    waiting: "Ждём SMS", done: "Код получен", cancelled: "Отменён", expired: "Время истекло",
    error: "Ошибка", paid: "Оплачен", pending: "Ожидает оплаты", failed: "Не оплачен"
  };
  var DB_KEY = "smshub_db_v1", SESSION_KEY = "smshub_session_v1", FLASH_KEY = "smshub_flash_v1";

  // ---------- утилиты ----------
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function money(c) {
    if (c == null) return "—";
    var sign = c < 0 ? "-" : "", v = Math.abs(Math.round(c));
    return sign + "$" + Math.floor(v / 100) + "." + ("0" + (v % 100)).slice(-2);
  }
  function moneyShort(c) {
    var v = Math.abs(c) / 100;
    return "$" + (v === Math.floor(v) ? v.toFixed(0) : v.toFixed(2));
  }
  function nowIso() { return new Date().toISOString(); }
  function shortDt(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    function p(n) { return ("0" + n).slice(-2); }
    return p(d.getDate()) + "." + p(d.getMonth() + 1) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function rnd(a, b) { return Math.floor(Math.random() * (b - a + 1)) + a; }
  function fmt(sec) {
    var s = Math.max(0, Math.floor(sec)), m = Math.floor(s / 60), r = s % 60;
    return m + ":" + (r < 10 ? "0" : "") + r;
  }
  function label(s) { return LABELS[s] || s; }
  function calcPrice(base, markup, minMargin) {
    var price = Math.ceil(base * (1 + markup / 100));
    return minMargin <= 0 ? price : Math.max(price, base + minMargin);
  }

  // ---------- хэш пароля (демо) ----------
  function weakHash(str) {
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0; i < str.length; i++) {
      var ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
  }
  function hashPw(pw, salt) {
    var data = salt + ":" + pw;
    if (window.crypto && crypto.subtle && window.TextEncoder) {
      return crypto.subtle.digest("SHA-256", new TextEncoder().encode(data)).then(function (buf) {
        return Array.prototype.map.call(new Uint8Array(buf), function (b) {
          return ("0" + b.toString(16)).slice(-2);
        }).join("");
      });
    }
    return Promise.resolve(weakHash(data));
  }
  function newSalt() { return Math.random().toString(36).slice(2) + Date.now().toString(36); }

  // ---------- «база данных» ----------
  var memoryDb = null;
  function load() {
    try {
      var raw = localStorage.getItem(DB_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* приватный режим */ }
    return memoryDb;
  }
  function save(db) {
    memoryDb = db;
    try { localStorage.setItem(DB_KEY, JSON.stringify(db)); } catch (e) { /* no-op */ }
  }
  function nextId(db, k) { db.seq[k] = (db.seq[k] || 0) + 1; return db.seq[k]; }

  function initDb() {
    var db = load();
    if (db && db.users) return Promise.resolve(db);
    db = {
      seq: {}, users: [], orders: [], topups: [], txns: [],
      settings: { markup: CFG.defaultMarkup, min_margin: CFG.defaultMinMargin },
      services: DEMO.map(function (s, i) {
        return { ext_id: i + 1, name: s[0], base_price: s[1], enabled: true, markup_override: null };
      })
    };
    var salt = newSalt();
    return hashPw(CFG.adminPassword, salt).then(function (h) {
      db.users.push({ id: nextId(db, "users"), username: CFG.adminLogin, role: "admin",
        balance: 0, salt: salt, hash: h, created_at: nowIso() });
      save(db);
      return db;
    });
  }

  // ---------- сессия и уведомления ----------
  function sessionUser(db) {
    var id = null;
    try { id = parseInt(localStorage.getItem(SESSION_KEY), 10); } catch (e) { /* */ }
    if (!id) return null;
    return db.users.filter(function (u) { return u.id === id; })[0] || null;
  }
  function setSession(id) {
    try { if (id) localStorage.setItem(SESSION_KEY, String(id)); else localStorage.removeItem(SESSION_KEY); } catch (e) { /* */ }
  }
  function flash(kind, text) {
    try { sessionStorage.setItem(FLASH_KEY, JSON.stringify({ kind: kind, text: text })); } catch (e) { /* */ }
  }
  function takeFlash() {
    try {
      var raw = sessionStorage.getItem(FLASH_KEY);
      sessionStorage.removeItem(FLASH_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function go(url, kind, text) {
    if (kind) flash(kind, text);
    window.location.href = url;
  }

  // ---------- доменная логика ----------
  function servicePrice(db, s) {
    var markup = s.markup_override == null ? db.settings.markup : s.markup_override;
    return calcPrice(s.base_price, markup, db.settings.min_margin);
  }
  function listServices(db, onlyEnabled) {
    return db.services.filter(function (s) { return !onlyEnabled || s.enabled; }).map(function (s) {
      var price = servicePrice(db, s);
      return Object.assign({}, s, { price: price, margin: price - s.base_price,
        free_count: (s._free == null ? (s._free = rnd(0, 40)) : s._free) });
    });
  }
  function txn(db, userId, kind, amount, orderId, note) {
    db.txns.push({ id: nextId(db, "txns"), user_id: userId, kind: kind, amount: amount,
      order_id: orderId || null, note: note || "", created_at: nowIso() });
  }
  function user(db, id) { return db.users.filter(function (u) { return u.id === id; })[0]; }

  function tickOrder(db, o) {
    // «поставщик»: SMS приходит через mockDelay секунд; по истечении окна — expired
    if (o.status !== "waiting") return o;
    var now = Date.now();
    if (now >= o.deliver_at) { o.status = "done"; o.updated_at = nowIso(); save(db); return o; }
    if (now >= new Date(o.expires_at).getTime()) { o.status = "expired"; o.code = null; o.updated_at = nowIso(); save(db); }
    return o;
  }
  function secondsLeft(o) { return Math.max(0, Math.floor((new Date(o.expires_at).getTime() - Date.now()) / 1000)); }

  function createOrder(db, u, ext) {
    var s = db.services.filter(function (x) { return x.ext_id === ext; })[0];
    if (!s) throw new Error("Сервис не найден");
    if (!s.enabled) throw new Error("Сервис временно отключён");
    var price = servicePrice(db, s);
    if (u.balance < price) throw new Error("Недостаточно средств на балансе");
    u.balance -= price;
    var d = CFG.mockDelay, id = nextId(db, "orders");
    var o = {
      id: id, user_id: u.id, service_ext: ext, service_name: s.name, base_cost: s.base_price, price: price,
      status: "waiting", phone: "+7 9" + rnd(10, 99) + " " + rnd(100, 999) + "-" + rnd(10, 99) + "-" + rnd(10, 99),
      code: String(rnd(100000, 999999)), created_at: nowIso(), updated_at: nowIso(),
      expires_at: new Date(Date.now() + CFG.waitSeconds * 1000).toISOString(),
      deliver_at: Date.now() + (d[0] + Math.random() * (d[1] - d[0])) * 1000
    };
    db.orders.push(o);
    txn(db, u.id, "charge", -price, id, s.name);
    save(db);
    return o;
  }
  function cancelOrder(db, u, o) {
    tickOrder(db, o);
    if (o.status === "done") return o;
    if (o.status !== "waiting") throw new Error("Заказ уже нельзя отменить");
    o.status = "cancelled"; o.updated_at = nowIso();
    u.balance += o.price;
    txn(db, u.id, "refund", o.price, o.id, "Отмена: " + o.service_name);
    save(db);
    return o;
  }
  function publicOrder(o) {
    return { id: o.id, status: o.status, code: o.status === "done" ? o.code : null,
      phone: o.phone, seconds_left: secondsLeft(o) };
  }
  function stats(db) {
    var today = new Date().toDateString();
    var todays = db.orders.filter(function (o) { return new Date(o.created_at).toDateString() === today; });
    var done = todays.filter(function (o) { return o.status === "done"; });
    var rev = done.reduce(function (a, o) { return a + o.price; }, 0);
    var cost = done.reduce(function (a, o) { return a + o.base_cost; }, 0);
    var allDone = db.orders.filter(function (o) { return o.status === "done"; });
    var ended = db.orders.filter(function (o) { return o.status !== "waiting"; });
    return {
      users: db.users.length, orders_today: todays.length, done_today: done.length,
      revenue_today: rev, margin_today: rev - cost,
      waiting: db.orders.filter(function (o) { return o.status === "waiting"; }).length,
      avg_check: allDone.length ? Math.round(allDone.reduce(function (a, o) { return a + o.price; }, 0) / allDone.length) : 0,
      conversion: ended.length ? Math.round(allDone.length * 100 / ended.length) : 0,
      balance_total: db.users.reduce(function (a, u) { return a + u.balance; }, 0)
    };
  }

  // ---------- общий каркас: шапка / подвал ----------
  function renderChrome(db, u, requireRole) {
    var nav = u
      ? '<a href="app.html">Кабинет</a><a href="history.html">История</a><a href="wallet.html">Баланс</a>' +
        (u.role === "admin" ? '<a href="admin.html">Админка</a>' : "") +
        '<a class="btn btn-ghost btn-sm" href="#" id="logout-link">Выйти</a>'
      : '<a href="login.html">Вход</a><a class="btn btn-primary btn-sm" href="register.html">Регистрация</a>';
    var f = takeFlash();
    $("top").innerHTML =
      '<header class="topbar"><a class="brand" href="index.html"><span class="brand-mark">' + esc(CFG.mark) +
      '</span><span class="brand-name">' + esc(CFG.brand) + '</span></a><nav class="nav">' + nav + "</nav></header>" +
      (f ? '<div class="flash ' + (f.kind === "ok" ? "ok" : "err") + '">' + esc(f.text) + "</div>" : "");
    $("foot").innerHTML =
      '<footer class="footer"><div class="footer-inner"><div><div class="footer-brand">' + esc(CFG.brand) +
      '</div><p class="muted small">Сервис выдачи номеров для приёма SMS-кодов. Поддержка: ' + esc(CFG.support) +
      '</p></div><div class="footer-links"><a href="terms.html">Условия и возврат</a></div></div></footer>';
    var lo = $("logout-link");
    if (lo) lo.addEventListener("click", function (e) { e.preventDefault(); setSession(null); go("index.html", "ok", "Вы вышли"); });
    document.querySelectorAll("[data-brand]").forEach(function (n) { n.textContent = CFG.brand; });
    document.querySelectorAll("[data-support]").forEach(function (n) { n.textContent = CFG.support; });
  }
  function balanceText(u) { return money(u.balance); }

  // ---------- страницы ----------
  var pages = {};

  pages.landing = function (db) {
    var svc = listServices(db, true);
    var cheapest = svc.length ? Math.min.apply(null, svc.map(function (s) { return s.price; })) : null;
    var c = $("cheapest"); if (c) c.textContent = cheapest ? "от " + moneyShort(cheapest) : "—";
    var mt = $("min-topup"); if (mt) mt.textContent = moneyShort(CFG.minTopup * 100);
    var box = $("popular");
    if (box && svc.length) {
      box.innerHTML = svc.slice(0, 4).map(function (s) {
        return '<div class="card service-card"><div class="service-name">' + esc(s.name) +
          '</div><div class="service-price">' + money(s.price) + '</div><div class="service-meta">приём SMS-кода</div></div>';
      }).join("");
    } else if (box) { var sec = $("popular-section"); if (sec) sec.hidden = true; }
  };

  pages.login = function (db) {
    var form = $("login-form");
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var name = form.username.value.trim().toLowerCase(), pw = form.password.value;
      var u = db.users.filter(function (x) { return x.username.toLowerCase() === name; })[0];
      var fail = function () { go("login.html", "err", "Неверный логин или пароль"); };
      if (!u) return fail();
      hashPw(pw, u.salt).then(function (h) {
        if (h !== u.hash) return fail();
        setSession(u.id);
        var next = new URLSearchParams(location.search).get("next");
        go(next && /^[a-z]+\.html$/.test(next) ? next : "app.html");
      });
    });
  };

  pages.register = function (db) {
    var form = $("register-form");
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var name = form.username.value.trim(), pw = form.password.value;
      if (!/^[A-Za-z0-9_.\-]{3,32}$/.test(name)) return go("register.html", "err", "Логин: 3–32 символа, латиница, цифры, . - _");
      if (pw.length < 8) return go("register.html", "err", "Пароль — минимум 8 символов");
      if (db.users.some(function (x) { return x.username.toLowerCase() === name.toLowerCase(); }))
        return go("register.html", "err", "Такой логин уже занят");
      var salt = newSalt();
      hashPw(pw, salt).then(function (h) {
        var u = { id: nextId(db, "users"), username: name, role: "user", balance: 0, salt: salt, hash: h, created_at: nowIso() };
        db.users.push(u); save(db); setSession(u.id);
        go("app.html", "ok", "Аккаунт создан. Пополните баланс, чтобы взять номер.");
      });
    });
  };

  pages.app = function (db, u) {
    $("balance").textContent = balanceText(u);
    var params = new URLSearchParams(location.search);
    var order = null, wanted = parseInt(params.get("order"), 10);
    if (wanted) order = db.orders.filter(function (o) { return o.id === wanted && o.user_id === u.id; })[0] || null;
    if (!order) order = db.orders.filter(function (o) { return o.user_id === u.id && o.status === "waiting"; }).pop() || null;
    if (order) { tickOrder(db, order); renderOrder(db, u, order); }

    var cat = $("catalog"), svc = listServices(db, true);
    if (!svc.length) { cat.outerHTML = '<div class="card empty"><p>Каталог пуст. Администратору нужно включить сервисы в админке.</p></div>'; return; }
    cat.innerHTML = svc.map(function (s) {
      return '<div class="card service-card" data-service="' + s.ext_id + '"><div class="service-name">' + esc(s.name) +
        '</div><div class="service-price">' + money(s.price) +
        '</div><button class="btn btn-primary btn-block" type="button" data-order="' + s.ext_id + '">Получить номер</button></div>';
    }).join("");
    cat.addEventListener("click", function (e) {
      var b = e.target.closest("[data-order]"); if (!b) return;
      var fresh = load(), fu = user(fresh, u.id);
      try {
        var o = createOrder(fresh, fu, parseInt(b.getAttribute("data-order"), 10));
        go("app.html?order=" + o.id);
      } catch (err) { go("app.html", "err", err.message); }
    });
  };

  function renderOrder(db, u, o) {
    var el = $("order-panel"); el.hidden = false;
    var body = o.status === "done"
      ? '<div class="code-wrap"><div class="code" id="order-code">' + esc(o.code) +
        '</div><button class="btn btn-ghost btn-sm" data-copy="order-code">Скопировать</button></div>' +
        '<p class="muted small">Код получен. Номер больше не будет выдан под этот сервис.</p>'
      : o.status === "waiting"
        ? '<div class="waiting"><div class="spinner"></div><div><div class="waiting-title">Ждём SMS</div>' +
          '<div class="muted small">Осталось <span id="order-timer">' + fmt(secondsLeft(o)) + "</span></div></div></div>"
        : '<p class="muted">' + esc(label(o.status)) + "</p>";
    el.innerHTML =
      '<div class="order-head"><span class="badge badge-accent">' + esc(o.service_name) + '</span><span class="order-phone">' +
      esc(o.phone) + '</span><span class="order-price">' + money(o.price) + '</span></div>' +
      '<div class="order-body" id="order-body">' + body + "</div>" +
      '<div class="order-actions">' + (o.status === "waiting"
        ? '<button class="btn btn-ghost btn-sm" id="cancel-btn" type="button">Отменить и вернуть</button>' : "") +
      '<a class="btn btn-ghost btn-sm" href="history.html">История</a></div>';
    bindCopy(el);
    var cb = $("cancel-btn");
    if (cb) cb.addEventListener("click", function () {
      if (!confirm("Отменить ожидание и вернуть деньги?")) return;
      var fresh = load(), fu = user(fresh, u.id), fo = fresh.orders.filter(function (x) { return x.id === o.id; })[0];
      try {
        var r = cancelOrder(fresh, fu, fo);
        if (r.status === "done") go("app.html?order=" + o.id, "ok", "Код уже пришёл — заберите его выше");
        else go("app.html", "ok", "Ожидание отменено, деньги вернулись на баланс");
      } catch (err) { go("app.html", "err", err.message); }
    });
    if (o.status === "waiting") {
      var tick = setInterval(function () {
        var fresh = load(), fo = fresh.orders.filter(function (x) { return x.id === o.id; })[0];
        if (!fo) return clearInterval(tick);
        tickOrder(fresh, fo);
        if (fo.status !== "waiting") { clearInterval(tick); renderOrder(fresh, user(fresh, u.id), fo); $("balance").textContent = balanceText(user(fresh, u.id)); return; }
        var t = $("order-timer"); if (t) t.textContent = fmt(secondsLeft(fo));
      }, 1000);
    }
  }

  function bindCopy(root) {
    root.querySelectorAll("[data-copy]").forEach(function (btn) {
      if (btn.dataset.bound) return; btn.dataset.bound = "1";
      btn.addEventListener("click", function () {
        var t = $(btn.getAttribute("data-copy")); if (!t) return;
        var text = t.textContent.trim(), old = btn.textContent;
        var done = function () { btn.textContent = "Скопировано"; setTimeout(function () { btn.textContent = old; }, 1500); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, done);
        else { var a = document.createElement("textarea"); a.value = text; document.body.appendChild(a); a.select();
          try { document.execCommand("copy"); } catch (e) { /* */ } document.body.removeChild(a); done(); }
      });
    });
  }

  pages.history = function (db, u) {
    db.orders.forEach(function (o) { tickOrder(db, o); });
    var rows = db.orders.filter(function (o) { return o.user_id === u.id; }).reverse();
    var box = $("history");
    if (!rows.length) { box.innerHTML = '<div class="card empty"><p>Пока ни одной операции. <a href="app.html">Взять номер</a></p></div>'; return; }
    box.innerHTML = '<div class="card table-wrap"><table class="table"><thead><tr><th>#</th><th>Сервис</th><th>Номер</th><th>Код</th><th>Цена</th><th>Статус</th><th>Когда</th></tr></thead><tbody>' +
      rows.map(function (o) {
        return '<tr><td class="muted">' + o.id + "</td><td>" + esc(o.service_name) + '</td><td class="mono">' + esc(o.phone) +
          '</td><td class="mono code-cell">' + esc(o.status === "done" ? o.code : "") + "</td><td>" + money(o.price) +
          '</td><td><span class="badge badge-' + o.status + '">' + label(o.status) + '</span></td><td class="muted small">' +
          shortDt(o.created_at) + "</td></tr>";
      }).join("") + "</tbody></table></div>";
  };

  pages.wallet = function (db, u) {
    $("balance-big").textContent = balanceText(u);
    var amt = $("topup-amount"); amt.min = CFG.minTopup; amt.max = CFG.maxTopup; amt.value = CFG.minTopup;
    document.querySelectorAll("[data-min-topup]").forEach(function (n) { n.textContent = CFG.minTopup; });
    document.querySelectorAll(".chip[data-amount]").forEach(function (c) {
      c.addEventListener("click", function () { amt.value = c.getAttribute("data-amount"); amt.focus(); });
    });
    $("topup-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var v = parseFloat(amt.value), provider = $("topup-form").provider.value;
      if (!isFinite(v) || v < CFG.minTopup || v > CFG.maxTopup)
        return go("wallet.html", "err", "Сумма от $" + CFG.minTopup + " до $" + CFG.maxTopup);
      var fresh = load(), id = nextId(fresh, "topups");
      var inv = "demo-" + id + "-" + Math.random().toString(36).slice(2, 8);
      fresh.topups.push({ id: id, user_id: u.id, amount: Math.round(v * 100), provider: provider, status: "pending",
        invoice: inv, created_at: nowIso() });
      save(fresh);
      go("pay.html?invoice=" + encodeURIComponent(inv));
    });
    var tops = db.topups.filter(function (t) { return t.user_id === u.id; }).reverse();
    $("topups").innerHTML = tops.length
      ? '<div class="card table-wrap"><table class="table"><thead><tr><th>#</th><th>Сумма</th><th>Способ</th><th>Статус</th><th>Создано</th><th></th></tr></thead><tbody>' +
        tops.map(function (t) {
          return '<tr><td class="muted">' + t.id + "</td><td>" + money(t.amount) + '</td><td class="muted">' + esc(t.provider) +
            '</td><td><span class="badge badge-' + t.status + '">' + label(t.status) + '</span></td><td class="muted small">' +
            shortDt(t.created_at) + "</td><td>" + (t.status === "pending" ? '<a class="link" href="pay.html?invoice=' +
            encodeURIComponent(t.invoice) + '">оплатить</a>' : "") + "</td></tr>";
        }).join("") + "</tbody></table></div>"
      : '<div class="card empty"><p>Пополнений ещё не было.</p></div>';
    var xs = db.txns.filter(function (x) { return x.user_id === u.id; }).reverse();
    $("txns").innerHTML = xs.length
      ? '<div class="card table-wrap"><table class="table"><thead><tr><th>Дата</th><th>Тип</th><th>Сумма</th><th>Комментарий</th></tr></thead><tbody>' +
        xs.map(function (x) {
          return '<tr><td class="muted small">' + shortDt(x.created_at) + '</td><td class="muted">' + esc(x.kind) + "</td><td>" +
            money(x.amount) + '</td><td class="muted small">' + esc(x.note) + "</td></tr>";
        }).join("") + "</tbody></table></div>"
      : '<div class="card empty"><p>Операций пока нет.</p></div>';
  };

  pages.pay = function (db, u) {
    var inv = new URLSearchParams(location.search).get("invoice");
    var t = db.topups.filter(function (x) { return x.invoice === inv && x.user_id === u.id; })[0];
    if (!t) return go("wallet.html", "err", "Счёт не найден");
    $("invoice").textContent = inv;
    $("invoice-amount").textContent = money(t.amount);
    $("pay-btn").addEventListener("click", function () {
      var fresh = load(), ft = fresh.topups.filter(function (x) { return x.invoice === inv; })[0];
      if (ft.status === "paid") return go("wallet.html", "ok", "Счёт уже оплачен");
      ft.status = "paid"; ft.paid_at = nowIso();
      user(fresh, u.id).balance += ft.amount;
      txn(fresh, u.id, "topup", ft.amount, null, "Пополнение " + ft.provider);
      save(fresh);
      go("wallet.html", "ok", "Баланс пополнен на " + money(ft.amount));
    });
  };

  pages.password = function (db, u) {
    var form = $("password-form");
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var cur = form.current.value, nw = form.new.value;
      if (nw.length < 8) return go("password.html", "err", "Новый пароль — минимум 8 символов");
      hashPw(cur, u.salt).then(function (h) {
        if (h !== u.hash) return go("password.html", "err", "Текущий пароль неверный");
        var salt = newSalt();
        hashPw(nw, salt).then(function (nh) {
          var fresh = load(), fu = user(fresh, u.id); fu.salt = salt; fu.hash = nh; save(fresh);
          go("wallet.html", "ok", "Пароль изменён");
        });
      });
    });
  };

  pages.terms = function () { /* статичная страница */ };

  pages.admin = function (db, u) {
    var s = stats(db), svc = listServices(db, false);
    var set = function (id, v) { $(id).textContent = v; };
    set("st-users", s.users); set("st-orders", s.orders_today); set("st-done", s.done_today);
    set("st-rev", money(s.revenue_today)); set("st-margin", money(s.margin_today)); set("st-wait", s.waiting);
    set("st-avg", s.avg_check ? money(s.avg_check) : "—"); set("st-conv", s.conversion + "%"); set("st-bal", money(s.balance_total));
    var f = $("settings-form");
    f.markup.value = db.settings.markup; f.min_margin.value = (db.settings.min_margin / 100).toFixed(2);
    var ex = svc[0];
    if (ex) set("example", "Пример: " + ex.name + " — закупка " + money(ex.base_price) + ", цена " + money(ex.price) + ".");
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      var m = parseFloat(f.markup.value), mm = parseFloat(f.min_margin.value);
      if (!isFinite(m) || !isFinite(mm)) return go("admin.html", "err", "Некорректные числа");
      if (m < 0 || m > 1000) return go("admin.html", "err", "Наценка должна быть в пределах 0…1000 %");
      if (mm < 0 || mm > 100) return go("admin.html", "err", "Минимальная маржа — от 0 до 100 $");
      var fresh = load(); fresh.settings.markup = m; fresh.settings.min_margin = Math.round(mm * 100); save(fresh);
      go("admin.html", "ok", "Настройки сохранены");
    });
    $("sync-btn").addEventListener("click", function () {
      var fresh = load();
      fresh.services.forEach(function (x) { delete x._free; });
      save(fresh); go("admin.html", "ok", "Загружено сервисов: " + fresh.services.length);
    });
    $("services").innerHTML = svc.map(function (x) {
      return '<tr><td>' + esc(x.name) + "</td><td>" + money(x.base_price) + "</td><td><b>" + money(x.price) + '</b></td><td class="muted">' +
        money(x.margin) + "</td><td>" + x.free_count + '</td><td colspan="3"><form class="inline-form" data-svc="' + x.ext_id +
        '"><input class="input input-xs" type="number" name="mo" step="any" min="0" max="1000" placeholder="общая" value="' +
        (x.markup_override == null ? "" : x.markup_override) + '"><label class="check"><input type="checkbox" name="en" ' +
        (x.enabled ? "checked" : "") + '> вкл</label><button class="btn btn-ghost btn-sm" type="submit">ОК</button></form></td></tr>';
    }).join("");
    $("services").addEventListener("submit", function (e) {
      e.preventDefault();
      var fm = e.target, fresh = load();
      var it = fresh.services.filter(function (x) { return x.ext_id === parseInt(fm.getAttribute("data-svc"), 10); })[0];
      var raw = fm.mo.value.trim(), mo = null;
      if (raw !== "") {
        mo = parseFloat(raw);
        if (!isFinite(mo)) return go("admin.html", "err", "Наценка сервиса — число или пусто");
        if (mo < 0 || mo > 1000) return go("admin.html", "err", "Наценка сервиса — от 0 до 1000 %");
      }
      it.markup_override = mo; it.enabled = fm.en.checked; save(fresh);
      go("admin.html", "ok", "Сервис обновлён");
    });
    var orders = db.orders.slice().reverse().slice(0, 50);
    $("orders").innerHTML = orders.map(function (o) {
      return '<tr><td class="muted">' + o.id + '</td><td class="muted">' + o.user_id + "</td><td>" + esc(o.service_name) +
        '</td><td class="mono">' + esc(o.phone) + "</td><td>" + money(o.price) + '</td><td class="muted">' + money(o.base_cost) +
        '</td><td><span class="badge badge-' + o.status + '">' + label(o.status) + '</span></td><td class="muted small">' +
        shortDt(o.created_at) + "</td></tr>";
    }).join("") || '<tr><td colspan="8" class="muted">Заказов пока нет</td></tr>';
    $("users").innerHTML = db.users.map(function (x) {
      return '<tr><td class="muted">' + x.id + "</td><td>" + esc(x.username) + '</td><td class="muted">' + x.role + "</td><td>" +
        money(x.balance) + '</td><td class="muted small">' + shortDt(x.created_at) + '</td><td><form class="inline-form" data-uid="' + x.id +
        '"><input class="input input-xs" type="number" name="amount" step="any" placeholder="$ (+/-)" inputmode="decimal">' +
        '<button class="btn btn-ghost btn-sm" type="submit">ОК</button></form></td></tr>';
    }).join("");
    $("users").addEventListener("submit", function (e) {
      e.preventDefault();
      var fm = e.target, v = parseFloat(fm.amount.value);
      if (!isFinite(v) || v === 0) return go("admin.html", "err", "Сумма равна нулю");
      if (Math.abs(v) > 100000) return go("admin.html", "err", "Слишком большая сумма");
      var fresh = load(), tu = user(fresh, parseInt(fm.getAttribute("data-uid"), 10)), c = Math.round(v * 100);
      tu.balance += c; txn(fresh, tu.id, "adjust", c, null, "Корректировка администратором"); save(fresh);
      go("admin.html", "ok", "Баланс изменён");
    });
  };

  // ---------- запуск ----------
  var PROTECTED = { app: 1, history: 1, wallet: 1, pay: 1, password: 1, admin: 1 };
  var GUEST_ONLY = { login: 1, register: 1 };

  initDb().then(function (db) {
    var page = document.body.getAttribute("data-page");
    var u = sessionUser(db);
    if (PROTECTED[page] && !u) return go("login.html?next=" + encodeURIComponent(location.pathname.split("/").pop()), "err", "Сначала войдите");
    if (page === "admin" && u.role !== "admin") return go("app.html", "err", "Нет доступа");
    if (GUEST_ONLY[page] && u) return go("app.html");
    renderChrome(db, u);
    if (pages[page]) pages[page](db, u);
  });
})();
