/* Back office for the reunion committee (admin/). One page: sign in with an emailed code, then Dashboard, Payments,
   Households, Emails, Requests, Money, Site data, Mail log, History and Settings. Everything is read from and written to the
   committee's Google Sheet through the Apps Script web app (window.LR.apiUrl, action "admin"); the backend checks the
   session and the Level (Admin or Viewer; the site owner is a Super Admin, which nobody else is shown) on every call and
   writes an Audit row for every change. History
   shows those rows: who changed what, and when. Settings, Defaults shows what every setting and template was to begin
   with, puts any of them back, and lets the Super Admin move that baseline and roll back to a saved version.
   Safety rules for this file: text from the Sheet is family-typed and is only ever put on the page with textContent
   (the h() helper below), never innerHTML; an email preview goes in a sandboxed frame with no scripts; the session token
   is kept in localStorage and sent only in the POST body. */
(function () {
  'use strict';
  var API = window.LR && window.LR.apiUrl;
  var SKEY = 'lr-admin-session', EKEY = 'lr-admin-email', TKEY = 'lr-admin-theme';
  var store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  };
  var S = { session: store.get(SKEY), me: null, d: null, loadedAt: 0, draft: {}, f: {}, preview: {}, syncing: false, stale: false };
  var app = document.getElementById('app'), main = null, navEl = null, syncEl = null;
  var TEXT = '︎';   // keeps the marks below as plain symbols, never picture emoji
  var VIEWS = [
    ['dash', 'Dashboard', '▦'], ['payments', 'Payments', '$'], ['households', 'Households', '⌂'], ['emails', 'Emails', '✉' + TEXT],
    ['requests', 'Requests', '⇄'], ['money', 'Money', 'Σ'], ['data', 'Site data', '⊞'], ['mail', 'Mail log', '≡'], ['history', 'History', '↺'], ['settings', 'Settings', '⚙' + TEXT]
  ];
  var AUDIENCE_TEXT = {
    all: 'Every registered household', unpaid: 'Households with a balance', paid: 'Households paid in full',
    everyone: 'Registered households and the Contacts tab', contacts: 'The Contacts tab only', unregistered: 'Contacts who have not registered',
    test: 'Only the committee address (a test)'
  };

  /* ---------- small helpers ---------- */
  function h(tag, attrs) {
    var el = document.createElement(tag), kids = Array.prototype.slice.call(arguments, 2);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === false || v == null) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    });
    (function add(list) {
      list.forEach(function (k) {
        if (k == null || k === false) return;
        if (Array.isArray(k)) add(k);
        else el.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
      });
    })(kids);
    return el;
  }
  function str(v) { return v == null ? '' : String(v); }
  function low(v) { return str(v).trim().toLowerCase(); }
  function yes(v) { return v === true || /^(yes|true|y|1)$/i.test(str(v).trim()); }
  function num(v) { return v === '' || v == null || isNaN(Number(v)) ? null : Number(v); }
  function money(n) {
    n = num(n); if (n === null) return '—';
    n = Math.round(n * 100) / 100;
    return (n < 0 ? '−' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
  }
  function toDate(s) {
    s = str(s); var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
    var d = s ? new Date(s) : null; return d && !isNaN(d) ? d : null;
  }
  function day(s) {
    var d = toDate(s); if (!d) return str(s);
    var o = { month: 'short', day: 'numeric' }; if (d.getFullYear() !== new Date().getFullYear()) o.year = 'numeric';
    return d.toLocaleDateString('en-US', o);
  }
  function when(s) {
    var d = toDate(s); if (!d) return str(s);
    if (/^\d{4}-\d{2}-\d{2}$/.test(str(s))) return day(s);
    return day(s) + ' ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
  function daysSince(s) { var d = toDate(s); return d ? Math.floor((Date.now() - d.getTime()) / 864e5) : null; }
  function today() { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  var SUPER = 'Super Admin';
  function isSuper() { return !!(S.me && S.me.level === SUPER); }
  function isAdmin() { return !!(S.me && (S.me.level === 'Admin' || S.me.level === SUPER)); }   // may change things
  function hhName(r) { return ((str(r.Preferred).trim() || str(r.First).trim()) + ' ' + str(r.Last).trim()).trim() || str(r['Household ID']); }
  function pill(text, tone) { return h('span', { class: 'pill' + (tone ? ' ' + tone : '') }, text); }
  function td(label, content, cls) { return h('td', { 'data-label': label, class: cls || null }, content); }
  function empty(text) { return h('div', { class: 'empty' }, text); }
  function go(hash) { if (location.hash !== hash) location.hash = hash; else render(); }

  /* People in a household, from the Attendees cell ("name · band · age · shirt · diet" per line). Mirrors bandOf_ in Code.gs. */
  function bands() { return (S.d && S.d.lists.bands) || []; }
  function bandKey(band, age) {
    var a = str(age).trim(), list = bands(), i;
    if (/^\d{1,3}$/.test(a) && +a < 130) for (i = 0; i < list.length; i++) if (+a >= list[i].min) return list[i].key;
    var b = str(band).trim();
    for (i = 0; i < list.length; i++) if (list[i].key === b || list[i].short === b) return list[i].key;
    var n = parseInt(a, 10);
    if (!isNaN(n) && n >= 0 && n < 130) for (i = 0; i < list.length; i++) if (n >= list[i].min) return list[i].key;
    return /child/i.test(b) ? 'c4' : 'a23';
  }
  function people(r) {
    return str(r.Attendees).split('\n').filter(function (l) { return l.trim(); }).map(function (l) {
      var f = l.split(' · ');
      return { name: f[0] || '', band: bandKey(f[1], f[2]), age: f[2] || '', shirt: f[3] || '', diet: f[4] || '' };
    });
  }
  function bandOf(key) { return bands().filter(function (b) { return b.key === key; })[0] || { label: key, short: key, fee: null }; }
  function feesSet() { return bands().length && bands().every(function (b) { return b.fee !== null; }); }

  function payStatus(p) { return str(p.Status).trim() || 'Reported'; }
  function payTone(s) { return s === 'Confirmed' ? 'ok' : s === 'Not received' ? 'bad' : 'warn'; }
  function regTone(s) { s = str(s); return /paid in full/i.test(s) ? 'ok' : /reported|partially/i.test(s) ? 'warn' : ''; }
  function regById(id) { return (S.d.regs || []).filter(function (r) { return r['Household ID'] === id; })[0] || null; }
  function waitingPays() { return (S.d.pays || []).filter(function (p) { return num(p.Amount) !== null && payStatus(p) === 'Reported'; }); }
  function openRequests() { return (S.d.requests || []).filter(function (q) { return /^(open|in progress)$/i.test(str(q.Status).trim() || 'Open'); }); }
  function failedMail() { return (S.d.mail && S.d.mail.counts && S.d.mail.counts.Failed) || 0; }

  /* Form fields bound to S.draft, so what someone has typed survives a refresh of the page's data. */
  function bind(el, key, init) {
    var isCheck = el.type === 'checkbox';
    var v = Object.prototype.hasOwnProperty.call(S.draft, key) ? S.draft[key] : init;
    if (isCheck) el.checked = !!v; else el.value = v == null ? '' : v;
    el.addEventListener(isCheck ? 'change' : 'input', function () { S.draft[key] = isCheck ? el.checked : el.value; });
    if (el.tagName === 'SELECT') el.addEventListener('change', function () { S.draft[key] = el.value; });
    return el;
  }
  function val(key, init) { return Object.prototype.hasOwnProperty.call(S.draft, key) ? S.draft[key] : init; }
  function clearDraft(prefix) { Object.keys(S.draft).forEach(function (k) { if (k.indexOf(prefix) === 0) delete S.draft[k]; }); }
  function ro(attrs) { attrs = attrs || {}; if (!isAdmin() && attrs.ro !== false) attrs.disabled = true; delete attrs.ro; return attrs; }
  function input(key, init, attrs) { return bind(h('input', Object.assign({ class: 'in', type: 'text' }, ro(attrs))), key, init); }
  function area(key, init, attrs) { return bind(h('textarea', Object.assign({ class: 'in' }, ro(attrs))), key, init); }
  function select(key, init, options, attrs) {
    var el = h('select', Object.assign({ class: 'in' }, ro(attrs)), options.map(function (o) {
      var v = Array.isArray(o) ? o[0] : o, t = Array.isArray(o) ? o[1] : o;
      return h('option', { value: v }, t);
    }));
    return bind(el, key, init);
  }
  function check(key, init, label, attrs) { return h('label', { class: 'check' }, bind(h('input', Object.assign({ type: 'checkbox' }, ro(attrs))), key, init), label); }
  function field(label, el, note, wide) { return h('label', { class: 'f' + (wide ? ' wide' : '') }, h('span', { class: 'l' }, label), el, note ? h('span', { class: 'note' }, note) : null); }

  /* ---------- talking to the backend ---------- */
  function call(body, timeout) {
    if (!API) return Promise.resolve({ ok: false, error: 'noapi', message: 'config.js has no apiUrl.' });
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, timeout || 120000) : 0;
    return fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), signal: ctl ? ctl.signal : undefined })
      .then(function (r) { return r.json(); })
      .catch(function () { return { ok: false, error: 'network', message: ctl && ctl.signal.aborted ? 'The Sheet took too long to answer. Press Reload to see whether the change went through.' : 'Could not reach the reunion server. Check your connection.' }; })
      .then(function (res) { clearTimeout(timer); return res || { ok: false, error: 'network', message: 'No answer.' }; });
  }
  function op(name, payload, timeout, tries) {
    tries = tries || 0;
    return call(Object.assign({ action: 'admin', session: S.session, op: name }, payload || {}), timeout).then(function (res) {
      if (res.error === 'busy' && tries < 2) return new Promise(function (ok) { setTimeout(ok, 1500 * (tries + 1)); }).then(function () { return op(name, payload, timeout, tries + 1); });
      if (res.error === 'session') { signOut('Your sign-in has ended. Please sign in again.'); }
      return res;
    });
  }
  /* A button that runs a write: shows it is working, says what happened, patches the local copy, then reloads in the background. */
  function act(btn, name, payload, opts) {
    opts = opts || {};
    if (btn) { btn.classList.add('wait'); btn.disabled = true; }
    return op(name, payload, opts.timeout).then(function (res) {
      if (btn) { btn.classList.remove('wait'); btn.disabled = false; }
      if (!res.ok) { if (res.error !== 'session') toast(res.message || 'That did not work.', true); return res; }
      if (opts.patch) opts.patch(res);
      if (res.message || opts.ok) toast(res.message || opts.ok);
      if (opts.after) opts.after(res);
      render();
      if (opts.reload !== false) load(true);
      return res;
    });
  }
  function upsert(list, item, key) {
    key = key || '_row';
    for (var i = 0; i < list.length; i++) if (list[i][key] === item[key]) { list[i] = item; return; }
    list.push(item);
  }

  /* ---------- toast and dialogs ---------- */
  var toastTimer = 0;
  function toast(text, bad) {
    var t = document.querySelector('.toast');
    if (!t) { t = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' }); document.body.appendChild(t); }
    t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = text; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, bad ? 9000 : 5000);
  }
  function ask(title, body, okLabel, cls) {
    return new Promise(function (done) {
      var d = h('dialog', { class: 'dlg' }, h('div', { class: 'dlg-in' }, h('h2', null, title), h('div', { class: 'body' }, body),
        h('div', { class: 'row end' },
          h('button', { class: 'btn', type: 'button', onclick: function () { d.close(); done(false); } }, 'Cancel'),
          h('button', { class: 'btn ' + (cls || 'pri'), type: 'button', onclick: function () { d.close(); done(true); } }, okLabel || 'OK'))));
      d.addEventListener('close', function () { d.remove(); done(false); });
      document.body.appendChild(d);
      if (d.showModal) d.showModal(); else done(window.confirm(title));
    });
  }

  /* ---------- theme ---------- */
  function themeSwitch() {
    function set(t) { store.set(TKEY, t === 'auto' ? null : t); if (t === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', t); paint(); }
    var wrap = h('div', { class: 'theme', role: 'group', 'aria-label': 'Theme' });
    function paint() {
      var now = store.get(TKEY) || 'auto';
      wrap.replaceChildren.apply(wrap, [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']].map(function (o) {
        return h('button', { type: 'button', 'aria-pressed': String(now === o[0]), onclick: function () { set(o[0]); } }, o[1]);
      }));
    }
    paint();
    return wrap;
  }

  /* ---------- sign in ---------- */
  /* "Sign in with Google" shows only when the Config tab has googleClientId (the backend says so in adminInfo). Google's
     script is loaded only then, and only on this page. The button hands back an ID token, which the backend checks with
     Google before it issues the same session as the email code. */
  var GSI = 'https://accounts.google.com/gsi/client', gInfo = null, gLoad = null, gInit = '', gCallback = null;
  function googleId() {
    if (!gInfo) gInfo = call({ action: 'adminInfo' }, 20000).then(function (r) { if (!r || !r.ok) gInfo = null; return r && r.ok ? r.google || '' : ''; });
    return gInfo;
  }
  function loadGsi() {
    if (!gLoad) gLoad = new Promise(function (ok, no) {
      if (window.google && google.accounts && google.accounts.id) return ok();
      var sc = document.createElement('script'); sc.src = GSI; sc.async = true;
      sc.onload = function () { ok(); }; sc.onerror = function () { gLoad = null; no(new Error('gsi')); };
      document.head.appendChild(sc);
    });
    return gLoad;
  }
  function isDark() {
    var t = document.documentElement.getAttribute('data-theme');
    return t ? t === 'dark' : !(window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches);
  }
  function googleButton(box, onCredential) {
    gCallback = onCredential;
    googleId().then(function (cid) {
      if (!cid || !box.isConnected) return;
      return loadGsi().then(function () {
        if (!box.isConnected) return;
        if (gInit !== cid) {
          google.accounts.id.initialize({ client_id: cid, ux_mode: 'popup', auto_select: false, cancel_on_tap_outside: true, itp_support: true,
            callback: function (r) { if (gCallback && r && r.credential) gCallback(r.credential); } });
          gInit = cid;
        }
        var holder = h('div', { class: 'gbtn' });
        box.replaceChildren(holder, h('div', { class: 'or' }, 'or by email'));
        google.accounts.id.renderButton(holder, { type: 'standard', theme: isDark() ? 'filled_black' : 'outline', size: 'large', text: 'signin_with', shape: 'rectangular', logo_alignment: 'left', width: Math.max(220, Math.min(360, holder.clientWidth || 320)) });
      });
    }).catch(function () { box.replaceChildren(); });
  }

  function signOut(message) {
    if (S.session) call({ action: 'adminLogout', session: S.session });
    S.session = null; S.me = null; S.d = null; S.draft = {}; store.set(SKEY, null);
    signInPage(message);
  }
  function signInPage(message) {
    main = null;
    var step = 'email', email = store.get(EKEY) || '';
    var box = h('div', { class: 'signin glass' });
    function draw(note, bad) {
      var msg = h('div', { class: 'msg' + (bad ? ' bad' : note ? ' ok' : ''), role: 'status' }, note || '');
      if (step === 'email') {
        var em = h('input', { class: 'in', type: 'email', autocomplete: 'email', inputmode: 'email', placeholder: 'you@example.com', value: email, required: true });
        var btn = h('button', { class: 'btn pri', type: 'submit' }, 'Email me a code');
        var gBox = h('div', { class: 'gbox' });
        box.replaceChildren(h('h1', null, 'Back office'), h('p', { class: 'lead' }, 'Lewis Family Reunion 2027 · committee only'), gBox,
          h('form', { class: 'stack', onsubmit: function (e) {
            e.preventDefault(); email = em.value.trim().toLowerCase();
            if (!email) return;
            btn.classList.add('wait'); btn.disabled = true;
            call({ action: 'adminCode', email: email }).then(function (res) {
              btn.classList.remove('wait'); btn.disabled = false;
              if (!res.ok) return draw(res.message || 'That did not work.', true);
              store.set(EKEY, email); step = 'code'; draw(res.message);
            });
          } }, field('Your email', em), btn, msg,
          h('p', { class: 'note' }, 'Only addresses on the Admins tab of the reunion Sheet can sign in. Ask an Admin to add you.')));
        googleButton(gBox, function (credential) {
          draw('Checking with Google…');
          call({ action: 'adminGoogle', credential: credential }).then(function (res) {
            if (!res.ok) return draw(res.message || 'Google sign-in did not work.', true);
            S.session = res.session; S.me = res.me; store.set(SKEY, res.session);
            if (res.me && res.me.email) store.set(EKEY, res.me.email);
            start();
          });
        });
        setTimeout(function () { em.focus(); }, 0);
      } else {
        var code = h('input', { class: 'in code-in', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', pattern: '[0-9]{6}', placeholder: '000000', required: true });
        var go2 = h('button', { class: 'btn pri', type: 'submit' }, 'Sign in');
        box.replaceChildren(h('h1', null, 'Check your email'), h('p', { class: 'lead' }, 'We sent a 6-digit code to ' + email + '.'),
          h('form', { class: 'stack', onsubmit: function (e) {
            e.preventDefault();
            go2.classList.add('wait'); go2.disabled = true;
            call({ action: 'adminLogin', email: email, code: code.value.replace(/\D/g, '') }).then(function (res) {
              go2.classList.remove('wait'); go2.disabled = false;
              if (!res.ok) { code.value = ''; code.focus(); return draw(res.message || 'That code did not work.', true); }
              S.session = res.session; S.me = res.me; store.set(SKEY, res.session);
              start();
            });
          } }, field('Sign-in code', code), go2, msg,
          h('div', { class: 'row' }, h('button', { class: 'btn ghost sm', type: 'button', onclick: function () { step = 'email'; draw(); } }, '← Use a different email'),
            h('span', { class: 'spacer' }), h('button', { class: 'btn ghost sm', type: 'button', onclick: function () { step = 'email'; draw('Ask for a new code below.'); } }, 'Send a new code'))));
        setTimeout(function () { code.focus(); }, 0);
      }
    }
    draw(message, !!message);
    app.replaceChildren(h('div', { class: 'cover' }, h('div', null, box, h('div', { class: 'row', style: 'justify-content:center;margin-top:14px' }, themeSwitch(), h('a', { class: 'btn sm ghost', href: 'guide.html' }, 'How this works')))));
  }

  /* ---------- the frame: top bar, nav, main ---------- */
  function shell() {
    syncEl = h('span', { class: 'sync', 'aria-live': 'polite' });
    navEl = h('nav', { class: 'nav glass', 'aria-label': 'Sections' });
    main = h('main', { id: 'main', tabindex: '-1' });
    app.replaceChildren(
      h('header', { class: 'top glass' }, h('div', { class: 'top-in' },
        h('a', { class: 'brand', href: '#dash' }, h('b', null, 'LFR'), h('span', null, 'Back office')),
        h('span', { class: 'top-sp' }), syncEl,
        h('button', { class: 'btn sm ghost', type: 'button', title: 'Load the latest from the Sheet', 'aria-label': 'Reload', onclick: function () { load(false); } }, '↻', h('span', { class: 'lbl' }, 'Reload')),
        themeSwitch(),
        h('a', { class: 'btn sm ghost guide-link', href: 'guide.html', target: '_blank', rel: 'noopener', title: 'How the back office works' }, 'Guide'),
        h('span', { class: 'who', title: S.me ? S.me.email : '' }, S.me ? S.me.name + ' · ' + S.me.level : ''),
        h('button', { class: 'btn sm', type: 'button', onclick: function () { signOut(); } }, 'Sign out'))),
      h('div', { class: 'shell' }, navEl, main));
  }
  function paintSync() {
    if (!syncEl) return;
    syncEl.replaceChildren(S.syncing ? 'Syncing…' : S.stale ? h('button', { class: 'btn sm', type: 'button', onclick: function () { S.stale = false; render(); } }, 'Show latest') :
      S.loadedAt ? 'Synced ' + new Date(S.loadedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '');
  }
  function paintNav(cur) {
    var counts = { payments: [waitingPays().length, 'warn'], requests: [openRequests().length, 'warn'], mail: [failedMail(), 'bad'] };
    navEl.replaceChildren.apply(navEl, VIEWS.map(function (v) {
      var c = counts[v[0]];
      return h('a', { href: '#' + v[0], 'aria-current': cur === v[0] ? 'page' : null },
        h('span', { class: 'ic', 'aria-hidden': 'true' }, v[2]), h('span', { class: 'lbl' }, v[1]),
        c && c[0] ? h('span', { class: 'badge ' + c[1] }, String(c[0])) : null);
    }));
  }
  function route() {
    var parts = decodeURIComponent(location.hash.replace(/^#/, '')).split('/');
    var v = VIEWS.some(function (x) { return x[0] === parts[0]; }) ? parts[0] : 'dash';
    return { view: v, arg: parts.slice(1).join('/') };
  }
  var lastRoute = '';
  function render() {
    if (!main || !S.d) return;
    var r = route(), key = r.view + '/' + r.arg, y = key === lastRoute ? window.scrollY : 0;
    paintNav(r.view); paintSync();
    var view = { dash: viewDash, payments: viewPayments, households: viewHouseholds, emails: viewEmails, requests: viewRequests, money: viewMoney, data: viewData, mail: viewMail, history: viewHistory, settings: viewSettings }[r.view];
    var out;
    try { out = view(r.arg); } catch (e) { out = h('div', { class: 'card glass' }, h('h2', null, 'This page hit a problem'), h('p', { class: 'muted' }, String(e && e.message || e))); if (window.console) console.error(e); }
    main.replaceChildren.apply(main, [].concat(out).filter(function (x) { return x != null && x !== false; }));
    if (key !== lastRoute) { window.scrollTo(0, 0); lastRoute = key; } else window.scrollTo(0, y);
    S.stale = false;
  }
  /* A refresh that arrives while someone is typing waits for them: the page offers "Show latest" instead of jumping. */
  function softRender() {
    var a = document.activeElement;
    if (main && a && main.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) { S.stale = true; paintSync(); paintNav(route().view); return; }
    render();
  }
  function load(quiet) {
    S.syncing = true; paintSync();
    return op('load').then(function (res) {
      S.syncing = false;
      if (!res.ok) { paintSync(); if (res.error !== 'session' && !quiet) toast(res.message || 'Could not load the Sheet.', true); return res; }
      S.d = res; S.me = res.me; S.loadedAt = Date.now();
      if (!main) { shell(); render(); } else softRender();
      return res;
    });
  }
  function start() {
    app.replaceChildren(h('div', { class: 'loading' }, 'Loading the Sheet…'));
    load(false).then(function (res) { if (!res.ok && res.error !== 'session') app.replaceChildren(h('div', { class: 'cover' }, h('div', { class: 'signin glass' }, h('h1', null, 'Could not load'), h('p', { class: 'lead' }, res.message || ''), h('button', { class: 'btn pri', type: 'button', onclick: start }, 'Try again'), ' ', h('button', { class: 'btn', type: 'button', onclick: function () { signOut(); } }, 'Sign out')))); });
  }
  function header(title, sub, acts) {
    return h('div', { class: 'head' }, h('div', null, h('h1', null, title), sub ? h('div', { class: 'sub' }, sub) : null), acts ? h('div', { class: 'acts' }, acts) : null);
  }
  function tile(k, v, s, href, tone) {
    return h(href ? 'a' : 'div', { class: 'tile', href: href || null }, h('div', { class: 'k' }, k), h('div', { class: 'v' + (tone ? ' ' + tone : '') }, v), s ? h('div', { class: 's' }, s) : null);
  }
  function chips(key, options, init) {
    var cur = S.f[key] === undefined ? init : S.f[key];
    return h('div', { class: 'chips', role: 'group' }, options.map(function (o) {
      return h('button', { type: 'button', class: 'chip', 'aria-pressed': String(cur === o[0]), onclick: function () { S.f[key] = o[0]; render(); } }, o[1], o[2] != null ? h('span', { class: 'n' }, String(o[2])) : null);
    }));
  }
  function searchBox(key, placeholder) {
    var el = h('input', { class: 'in search', type: 'search', placeholder: placeholder, value: S.f[key] || '', 'aria-label': placeholder });
    var t = 0;
    el.addEventListener('input', function () { clearTimeout(t); t = setTimeout(function () { S.f[key] = el.value; var pos = el.selectionStart; render(); var again = main.querySelector('input[type=search]'); if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch (e) {} } }, 200); });
    return el;
  }

  /* ---------- Dashboard ---------- */
  function viewDash() {
    var d = S.d, mi = d.money.moneyIn, mo = d.money.moneyOut, regs = d.regs;
    var ppl = 0, byBand = {};
    regs.forEach(function (r) { people(r).forEach(function (p) { ppl++; byBand[p.band] = (byBand[p.band] || 0) + 1; }); });
    var bandLine = bands().map(function (b) { return b.short + ' ' + (byBand[b.key] || 0); }).join(' · ');
    var wait = waitingPays(), reqs = openRequests(), sched = d.updates.filter(function (u) { return yes(u.Approved) && !str(u['Sent at']).trim(); });
    var recent = regs.slice().sort(function (a, b) { return str(b.Registered).localeCompare(str(a.Registered)); }).slice(0, 6);
    return [
      header('Dashboard', 'Hello ' + S.me.name + '. Everything here comes straight from the reunion Sheet.' + (isAdmin() ? '' : ' You have view-only access.')),
      h('div', { class: 'tiles' },
        tile('Households', String(regs.length), plural(ppl, 'person', 'people'), '#households'),
        tile('By age', String(ppl), bandLine),
        tile('Expected', mi.expected === null ? 'Fees not set' : money(mi.expected), 'from registered households'),
        tile('Confirmed', money(mi.confirmed), plural(mi.confirmedCount, 'payment'), '#payments', 'ok'),
        tile('Waiting', money(mi.waiting), plural(mi.waitingCount, 'payment') + ' to check', '#payments', mi.waitingCount ? 'warn' : ''),
        tile('Still owed', mi.owed === null ? '—' : money(mi.owed), mi.paidInFull + ' paid in full · ' + mi.partly + ' partly'),
        tile('Cash on hand', money(d.money.cash), 'paid out ' + money(mo.paid), '#money')),
      h('div', { class: 'grid2' },
        h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, 'Needs a look')),
          h('div', { class: 'list' },
            needRow(wait.length, 'payment', 'waiting for confirmation', '#payments', 'warn'),
            needRow(reqs.length, 'request', 'open', '#requests', 'warn'),
            needRow(failedMail(), 'email', 'failed to send', '#mail', 'bad'),
            needRow(d.money.stale.length, 'payment', 'waiting more than 3 days', '#payments', 'warn'),
            needRow(d.money.noReceipt.length, 'paid expense', 'without a receipt link', '#money', 'warn'),
            needRow(sched.length, 'approved email', 'waiting to go out', '#emails', ''))),
        h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, 'Newest households'), h('div', { class: 'acts' }, h('a', { class: 'btn sm', href: '#households' }, 'All'))),
          recent.length ? h('div', { class: 'list' }, recent.map(function (r) {
            return h('div', { class: 'item' }, h('div', { class: 'item-h' }, h('a', { href: '#households/' + encodeURIComponent(r['Household ID']) }, hhName(r)),
              h('span', { class: 'faint' }, day(r.Registered)), h('span', { class: 'right' }, pill(str(r.Status) || 'Registered', regTone(r.Status)))),
              h('div', { class: 'meta' }, h('span', null, plural(people(r).length, 'person', 'people')), r.Branch ? h('span', null, r.Branch) : null, h('span', { class: 'num' }, 'Due ' + money(r.Due))));
          })) : empty('Nobody has registered yet.'))),
      h('div', { class: 'card glass', style: 'margin-top:16px' }, h('div', { class: 'card-h' }, h('h2', null, 'Latest changes'), h('span', { class: 'note' }, 'Who changed what'), h('div', { class: 'acts' }, h('a', { class: 'btn sm', href: '#history' }, 'All history'))),
        d.audit.length ? h('div', { class: 'tw' }, h('table', { class: 't cards' }, h('thead', null, h('tr', null, ['When', 'Who', 'What', 'Detail'].map(function (x) { return h('th', null, x); }))),
          h('tbody', null, d.audit.filter(function (a) { return auditKind(a) !== 'signin'; }).slice(0, 12).map(function (a) {
            return h('tr', null, td('When', when(a.When), 'first'), td('Who', str(a.Who).replace(/\s*<.*>$/, '')), td('What', [a.Action, a.Target ? h('span', { class: 'sub' }, a.Target) : null]), td('Detail', a.Detail));
          })))) : empty('No changes made in the back office yet.'))
    ];
  }
  function needRow(n, one, what, href, tone) {
    return h('div', { class: 'item' }, h('div', { class: 'item-h' }, h('span', { class: 'badge ' + (n ? tone : '') }, String(n)), h('a', { href: href }, plural(n, one) + ' ' + what)));
  }

  /* ---------- Payments ---------- */
  function viewPayments() {
    var d = S.d, wait = waitingPays().slice().sort(function (a, b) { return str(a.Reported).localeCompare(str(b.Reported)); });
    var emailOn = S.f.payEmail === undefined ? true : S.f.payEmail;
    var filter = S.f.payFilter || 'all', q = low(S.f.paySearch);
    var all = d.pays.filter(function (p) { return num(p.Amount) !== null; }).slice().reverse();
    var counts = { all: all.length }; all.forEach(function (p) { var s = payStatus(p); counts[s] = (counts[s] || 0) + 1; });
    var shown = all.filter(function (p) {
      if (filter !== 'all' && payStatus(p) !== filter) return false;
      if (!q) return true;
      var reg = regById(p['Household ID']);
      return [p['Payment ID'], p['Household ID'], p.Household, p.Method, p.Reference, p.Note, p['Received by'], reg ? hhName(reg) : ''].join(' ').toLowerCase().indexOf(q) >= 0;
    });
    return [
      header('Payments', 'Confirm what has arrived. Each household gets a receipt email unless you turn that off.', isAdmin() ? [
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: emailOn, onchange: function (e) { S.f.payEmail = e.target.checked; render(); } }), 'Email receipts'),
        h('a', { class: 'btn pri', href: '#payments', onclick: function (e) { e.preventDefault(); S.f.payAdd = !S.f.payAdd; render(); } }, '+ Record a payment')] : null),
      S.f.payAdd && isAdmin() ? payAddForm() : null,
      h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, 'Waiting for a look'), h('span', { class: 'note' }, wait.length ? 'Oldest first. Check the money arrived, then confirm.' : '')),
        wait.length ? h('div', { class: 'list' }, wait.map(function (p) { return payItem(p, emailOn); })) : empty('Nothing waiting. Every reported payment has been checked.')),
      h('div', { class: 'card glass' },
        h('div', { class: 'card-h' }, h('h2', null, 'All payments'), h('div', { class: 'acts' }, searchBox('paySearch', 'Search name, ID, reference'))),
        chips('payFilter', [['all', 'All', counts.all], ['Reported', 'Waiting', counts.Reported || 0], ['Confirmed', 'Confirmed', counts.Confirmed || 0], ['Not received', 'Not received', counts['Not received'] || 0]], 'all'),
        h('div', { class: 'tw', style: 'margin-top:10px' }, shown.length ? h('table', { class: 't cards' },
          h('thead', null, h('tr', null, ['Household', 'Amount', 'Method', 'Sent', 'Status', 'Received by', 'Receipt', ''].map(function (x, i) { return h('th', { class: i === 1 ? 'r' : null }, x); }))),
          h('tbody', null, shown.slice(0, 400).map(function (p) {
            var reg = regById(p['Household ID']), st = payStatus(p);
            return h('tr', null,
              td('Household', [reg ? h('a', { href: '#households/' + encodeURIComponent(reg['Household ID']) }, hhName(reg)) : h('span', null, str(p.Household) || 'No household'), h('span', { class: 'sub' }, [p['Payment ID'], p['Household ID']].filter(Boolean).join(' · ') || 'Typed in the Sheet')], 'first'),
              td('Amount', money(p.Amount), 'r num'), td('Method', [p.Method, p.Reference ? h('span', { class: 'sub' }, p.Reference) : null]), td('Sent', day(p['Date sent']) || day(p.Reported)),
              td('Status', [pill(st, payTone(st)), p['Confirmed by'] ? h('span', { class: 'sub' }, 'by ' + p['Confirmed by']) : null]), td('Received by', p['Received by'] || h('span', { class: 'faint' }, '—')),
              td('Receipt', str(p['Receipt sent']) ? h('span', { class: 'faint', title: p['Receipt sent'] }, str(p['Receipt sent']).split(' · ')[0] + (/not emailed/.test(p['Receipt sent']) ? ' (no email)' : ' ✓')) : h('span', { class: 'faint' }, '—')),
              td('', isAdmin() ? payStatusMenu(p, emailOn) : null));
          }))) : empty('No payments match.')))
    ];
  }
  function payRef(p) { return str(p['Payment ID']).trim() ? { paymentId: p['Payment ID'] } : { row: p._row, match: { Amount: p.Amount, Household: str(p.Household) } }; }
  function payItem(p, emailOn) {
    var reg = regById(p['Household ID']), waited = daysSince(p.Reported);
    var who = reg ? hhName(reg) : str(p.Household) || 'Unknown household';
    return h('div', { class: 'item' },
      h('div', { class: 'item-h' }, h('span', { class: 'amt num' }, money(p.Amount)), reg ? h('a', { href: '#households/' + encodeURIComponent(reg['Household ID']) }, who) : h('span', null, who),
        waited !== null ? h('span', { class: waited >= 3 ? 'warn' : 'faint' }, waited === 0 ? 'today' : plural(waited, 'day') + ' waiting') : null,
        isAdmin() ? h('span', { class: 'right' },
          h('button', { class: 'btn sm okb', type: 'button', onclick: function (e) { setPay(e.currentTarget, p, 'Confirmed', emailOn, who); } }, '✓ Confirm'),
          h('button', { class: 'btn sm badb', type: 'button', onclick: function (e) { setPay(e.currentTarget, p, 'Not received', emailOn, who); } }, '✕ Not received')) : null),
      h('div', { class: 'meta' }, h('span', null, p.Method || 'No method'), p['Date sent'] ? h('span', null, 'sent ' + day(p['Date sent'])) : null, p.Reference ? h('span', null, 'ref ' + p.Reference) : null,
        p['Received by'] ? h('span', null, 'to ' + p['Received by']) : h('span', { class: 'warn' }, 'Received by not filled in'),
        h('span', { class: 'faint' }, [p['Household ID'], p['Payment ID']].filter(Boolean).join(' · '))),
      p.Note ? h('div', { class: 'meta pre' }, p.Note) : null,
      !reg ? h('div', { class: 'meta warn' }, 'No household matched, so no receipt can be emailed. Fix the Household ID in the Sheet, or record it again below.') : null);
  }
  function setPay(btn, p, status, emailOn, who) {
    var mail = emailOn && status !== 'Reported';
    var body = money(p.Amount) + ' from ' + who + ' becomes ' + status + '. ' +
      (mail ? (status === 'Confirmed' ? 'They get a "Payment confirmed" email with their new balance.' : 'They get an email saying the committee has not found it yet.') : 'No email is sent.');
    ask(status === 'Confirmed' ? 'Confirm this payment?' : status === 'Not received' ? 'Mark as not received?' : 'Set back to waiting?', body, status === 'Confirmed' ? 'Confirm' : 'Yes', status === 'Not received' ? 'badb' : 'pri').then(function (yes2) {
      if (!yes2) return;
      act(btn, 'paySet', Object.assign({ status: status, email: mail }, payRef(p)), { patch: function (res) { upsert(S.d.pays, res.payment); } });
    });
  }
  function payStatusMenu(p, emailOn) {
    var st = payStatus(p);
    var sel = h('select', { class: 'in', 'aria-label': 'Change status', style: 'min-width:130px;padding:4px 26px 4px 8px;font-size:.75rem' },
      S.d.lists.payStatuses.map(function (s) { return h('option', { value: s, selected: s === st }, s === 'Reported' ? 'Waiting' : s); }));
    sel.addEventListener('change', function () { var to = sel.value; sel.value = st; setPay(sel, p, to, emailOn, regById(p['Household ID']) ? hhName(regById(p['Household ID'])) : str(p.Household)); });
    return sel;
  }
  function householdOptions() {
    return S.d.regs.slice().sort(function (a, b) { return hhName(a).localeCompare(hhName(b)); }).map(function (r) { return [r['Household ID'], hhName(r) + ' · ' + r['Household ID']]; });
  }
  function payAddForm(fixedId) {
    var k = 'pay:' + (fixedId || '') + ':', lists = S.d.lists, msg = h('div', { class: 'msg' });
    var holders = [''].concat(S.d.holders.map(function (x) { return x.Name; }));
    var btn = h('button', { class: 'btn pri', type: 'button' }, 'Save payment');
    btn.addEventListener('click', function () {
      var p = { householdId: fixedId || val(k + 'hh', ''), amount: val(k + 'amt', ''), method: val(k + 'method', lists.payMethods[0]), date: val(k + 'date', today()), ref: val(k + 'ref', ''),
        receivedBy: val(k + 'by', ''), status: val(k + 'st', 'Confirmed'), note: val(k + 'note', ''), email: val(k + 'mail', true) };
      if (!p.householdId) { msg.className = 'msg bad'; msg.textContent = 'Pick the household.'; return; }
      act(btn, 'payAdd', { payment: p }, { patch: function (res) { S.d.pays.push(res.payment); if (res.reg) upsert(S.d.regs, res.reg, 'Household ID'); clearDraft(k); S.f.payAdd = false; S.f['hhPay:' + (fixedId || '')] = false; }, ok: 'Payment saved.' });
    });
    return h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, 'Record a payment'), h('span', { class: 'note' }, 'For money that came in by hand: cash, a check, or a transfer nobody reported.')),
      h('div', { class: 'form' },
        fixedId ? null : field('Household', select(k + 'hh', '', [['', 'Choose…']].concat(householdOptions())), null, true),
        field('Amount', input(k + 'amt', '', { inputmode: 'decimal', placeholder: '245' })),
        field('Method', select(k + 'method', lists.payMethods[0], lists.payMethods)),
        field('Date received', input(k + 'date', today(), { type: 'date' })),
        field('Reference', input(k + 'ref', '', { placeholder: 'Check number, confirmation' })),
        field('Received by', select(k + 'by', '', holders.map(function (x) { return [x, x || 'From the Holders tab, by method']; }))),
        field('Status', select(k + 'st', 'Confirmed', [['Confirmed', 'Confirmed (money is here)'], ['Reported', 'Waiting (check it later)']])),
        field('Note', input(k + 'note', ''), null, true)),
      h('div', { class: 'row', style: 'margin-top:12px' }, check(k + 'mail', true, 'Email the household a receipt'), h('span', { class: 'spacer' }), btn), msg);
  }

  /* ---------- Households ---------- */
  function viewHouseholds(arg) {
    if (arg) return householdDetail(arg);
    var regs = S.d.regs, f = S.f.hhFilter || 'all', q = low(S.f.hhSearch), br = S.f.hhBranch || '';
    var tests = {
      all: function () { return true; }, owes: function (r) { return (num(r.Balance) || 0) > 0; }, paid: function (r) { return /paid in full/i.test(r.Status); },
      none: function (r) { return !(num(r.Confirmed) > 0); }, waiting: function (r) { return (num(r.Awaiting) || 0) > 0; }, optout: function (r) { return yes(r['Mail opt-out']); }
    };
    var count = function (k) { return regs.filter(tests[k]).length; };
    var shown = regs.filter(function (r) {
      if (!tests[f](r)) return false;
      if (br && str(r.Branch) !== br) return false;
      return !q || [r['Household ID'], r.First, r.Last, r.Preferred, r.Email, r.Phone, r.City, r.State, r.Attendees].join(' ').toLowerCase().indexOf(q) >= 0;
    }).sort(function (a, b) { return str(a.Last).localeCompare(str(b.Last)) || hhName(a).localeCompare(hhName(b)); });
    var totalPeople = shown.reduce(function (s, r) { return s + people(r).length; }, 0);
    return [
      header('Households', plural(regs.length, 'household') + ' registered.', isAdmin() ? h('button', { class: 'btn pri', type: 'button', onclick: function () { S.f.hhAdd = !S.f.hhAdd; render(); } }, S.f.hhAdd ? 'Close' : '+ Add household') : null),
      S.f.hhAdd && isAdmin() ? regAddForm() : null,
      h('div', { class: 'card glass' },
        h('div', { class: 'row', style: 'margin-bottom:10px' }, searchBox('hhSearch', 'Search name, email, ID, city, person'),
          S.d.lists.branches.length > 1 ? h('select', { class: 'in', style: 'max-width:200px', 'aria-label': 'Branch', onchange: function (e) { S.f.hhBranch = e.target.value; render(); } },
            h('option', { value: '' }, 'All branches'), S.d.lists.branches.map(function (b) { return h('option', { value: b, selected: b === br }, b); })) : null),
        chips('hhFilter', [['all', 'All', regs.length], ['owes', 'Owes', count('owes')], ['waiting', 'Payment waiting', count('waiting')], ['paid', 'Paid in full', count('paid')], ['none', 'Nothing paid', count('none')], ['optout', 'Opted out of mail', count('optout')]], 'all'),
        h('div', { class: 'note', style: 'margin:10px 0 4px' }, plural(shown.length, 'household') + ', ' + plural(totalPeople, 'person', 'people') + ' shown'),
        h('div', { class: 'tw' }, shown.length ? h('table', { class: 't cards' },
          h('thead', null, h('tr', null, ['Household', 'People', 'From', 'Due', 'Paid', 'Balance', 'Status'].map(function (x, i) { return h('th', { class: i >= 3 && i <= 5 ? 'r' : null }, x); }))),
          h('tbody', null, shown.map(function (r) {
            return h('tr', { class: 'click', onclick: function () { go('#households/' + encodeURIComponent(r['Household ID'])); } },
              td('Household', [h('a', { href: '#households/' + encodeURIComponent(r['Household ID']), onclick: function (e) { e.stopPropagation(); } }, hhName(r)), h('span', { class: 'sub' }, r['Household ID'] + (yes(r['Mail opt-out']) ? ' · no mail' : ''))], 'first'),
              td('People', String(people(r).length), 'num'), td('From', [r.City, r.State].filter(Boolean).join(', ')),
              td('Due', money(r.Due), 'r num'), td('Paid', money(r.Confirmed), 'r num'), td('Balance', h('span', { class: (num(r.Balance) || 0) > 0 ? '' : 'ok' }, money(r.Balance)), 'r num'),
              td('Status', pill(str(r.Status) || 'Registered', regTone(r.Status))));
          }))) : empty('No households match.')))
    ];
  }
  function householdDetail(id) {
    var r = regById(id);
    if (!r) return [header('Household not found', id, h('a', { class: 'btn', href: '#households' }, '← All households')), h('div', { class: 'card glass' }, empty('It may have been renamed in the Sheet. Press Reload.'))];
    var k = 'hh:' + id + ':', pays = S.d.pays.filter(function (p) { return p['Household ID'] === id && num(p.Amount) !== null; });
    var mails = (S.d.mail.rows || []).filter(function (m) { return m['Household ID'] === id || low(m.To) === low(r.Email); });
    var reqs = S.d.requests.filter(function (q) { return q['Household ID'] === id; });
    var fields = [['First', 'First name'], ['Middle', 'Middle'], ['Last', 'Last name'], ['Preferred', 'Goes by'], ['Email', 'Email'], ['Phone', 'Phone'], ['City', 'City'], ['State', 'State'],
      ['Branch', 'Branch'], ['Parents', 'Parents'], ['Grandparent', 'Grandparent'], ['Spouse', 'Spouse'], ['Lodging', 'Lodging'], ['Arrive', 'Arrive'], ['Depart', 'Depart']];
    var saveBtn = h('button', { class: 'btn pri', type: 'button' }, 'Save changes');
    saveBtn.addEventListener('click', function () {
      var out = {}, days = Object.keys(S.d.lists.days).filter(function (dk) { return val(k + 'day:' + dk, str(r.Days).indexOf(S.d.lists.days[dk]) >= 0); });
      fields.concat([['Needs'], ['Show on list'], ['Mail opt-out']]).forEach(function (f) {
        var key = k + f[0]; if (Object.prototype.hasOwnProperty.call(S.draft, key)) out[f[0]] = S.draft[key] === true ? 'Yes' : S.draft[key] === false ? 'No' : S.draft[key];
      });
      out.days = days;
      act(saveBtn, 'regEdit', { householdId: id, fields: out }, { patch: function (res) { upsert(S.d.regs, res.reg, 'Household ID'); clearDraft(k); } });
    });
    var resendBtn = h('button', { class: 'btn', type: 'button' }, S.d.cfg.siteLive === 'Yes' ? 'Email a new private link' : 'Email the registration again');
    resendBtn.addEventListener('click', function () {
      var live = S.d.cfg.siteLive === 'Yes';
      ask(live ? 'Send a new private link?' : 'Send the registration email again?', live ? 'A fresh link goes to ' + r.Email + '. Older links and registration codes for this household stop working, so they will need the new email.' : 'The registration email goes to ' + r.Email + ' again.', 'Send').then(function (ok) {
        if (ok) act(resendBtn, 'regResend', { householdId: id }, { reload: true });
      });
    });
    return [
      header(hhName(r), [r['Household ID'], r.Branch, 'registered ' + day(r.Registered), r.Updated ? 'changed ' + day(r.Updated) : ''].filter(Boolean).join(' · '),
        [h('a', { class: 'btn', href: '#households' }, '← All'), isAdmin() && r.Email ? resendBtn : null]),
      h('div', { class: 'tiles' }, tile('Status', h('span', { style: 'font-size:.9rem' }, pill(str(r.Status) || 'Registered', regTone(r.Status)))), tile('Total due', money(r.Due)),
        tile('Confirmed', money(r.Confirmed), null, null, 'ok'), tile('Waiting', money(r.Awaiting), null, null, num(r.Awaiting) ? 'warn' : ''), tile('Balance', money(r.Balance))),
      attendeeCard(r),
      h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, 'Contact and travel'), isAdmin() ? h('div', { class: 'acts' }, saveBtn) : null),
        h('div', { class: 'form' }, fields.map(function (f) {
          var t = f[0] === 'Arrive' || f[0] === 'Depart' ? 'date' : f[0] === 'Email' ? 'email' : f[0] === 'Phone' ? 'tel' : 'text';
          return field(f[1], input(k + f[0], str(r[f[0]]), { type: t }));
        }),
        field('Days', h('div', { class: 'row' }, Object.keys(S.d.lists.days).map(function (dk) { return check(k + 'day:' + dk, str(r.Days).indexOf(S.d.lists.days[dk]) >= 0, S.d.lists.days[dk]); })), null, true),
        field('Other needs', area(k + 'Needs', str(r.Needs)), null, true),
        h('div', { class: 'row wide' }, check(k + 'Show on list', yes(r['Show on list']), 'Show on the family roll'), check(k + 'Mail opt-out', yes(r['Mail opt-out']), 'Opted out of committee emails (replied STOP)')))),
      h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, 'Payments'), isAdmin() ? h('div', { class: 'acts' }, h('button', { class: 'btn sm', type: 'button', onclick: function () { S.f['hhPay:' + id] = !S.f['hhPay:' + id]; render(); } }, '+ Record a payment')) : null),
        pays.length ? h('div', { class: 'list' }, pays.map(function (p) { return payItemShort(p); })) : empty('No payments yet.')),
      S.f['hhPay:' + id] && isAdmin() ? payAddForm(id) : null,
      h('div', { class: 'grid2' },
        h('div', { class: 'card glass' }, h('h2', null, 'Requests'), reqs.length ? h('div', { class: 'list' }, reqs.map(function (q) { return h('div', { class: 'item' }, h('div', { class: 'item-h' }, h('a', { href: '#requests' }, q.ID), pill(q.Status || 'Open', /done/i.test(q.Status) ? 'ok' : 'warn'), h('span', { class: 'faint' }, day(q.Created))), h('div', { class: 'meta pre' }, q.Request)); })) : empty('No requests from this household.')),
        h('div', { class: 'card glass' }, h('h2', null, 'Emails'), mails.length ? h('div', { class: 'list' }, mails.slice(0, 20).map(function (m) {
          return h('div', { class: 'item' }, h('div', { class: 'item-h' }, h('span', null, m.Subject), h('span', { class: 'right' }, pill(m.Status, mailTone(m.Status)))), h('div', { class: 'meta' }, h('span', null, when(m.Sent || m.Queued)), h('span', null, m.Kind)));
        })) : empty('No emails in the recent mail log.')))
    ];
  }
  function payItemShort(p) {
    var st = payStatus(p);
    return h('div', { class: 'item' }, h('div', { class: 'item-h' }, h('span', { class: 'amt num' }, money(p.Amount)), h('span', null, p.Method), h('span', { class: 'faint' }, day(p['Date sent']) || day(p.Reported)),
      h('span', { class: 'right' }, pill(st, payTone(st)), isAdmin() ? payStatusMenu(p, S.f.payEmail === undefined ? true : S.f.payEmail) : null)),
      h('div', { class: 'meta' }, p.Reference ? h('span', null, 'ref ' + p.Reference) : null, p['Received by'] ? h('span', null, 'to ' + p['Received by']) : null, p['Confirmed by'] ? h('span', null, 'by ' + p['Confirmed by']) : null, h('span', { class: 'faint' }, p['Payment ID'])));
  }
  function attendeeCard(r) {
    var id = r['Household ID'], k = 'att:' + id;
    var list = S.draft[k] || people(r).map(function (p) { return { name: p.name, band: p.band, age: p.age, shirt: p.shirt, diet: p.diet }; });
    var dirty = !!S.draft[k], dis = !isAdmin();
    var note = h('span', { class: 'note' });
    var save = h('button', { class: 'btn pri', type: 'button', disabled: !dirty }, 'Save people');
    function feeText() {
      var due = feesSet() ? list.reduce(function (s, p) { return s + (bandOf(bandKey(p.band, p.age)).fee || 0); }, 0) : null;
      note.textContent = plural(list.length, 'person', 'people') + (due !== null ? ' · fee ' + money(due) + (S.draft[k] ? ' after saving' : '') : '');
    }
    function touched() { S.draft[k] = list; save.disabled = false; feeText(); }
    function redraw(l) { S.draft[k] = l; render(); }   // adding or removing a person redraws; typing never does, so focus stays put
    save.addEventListener('click', function () {
      act(save, 'regAttendees', { householdId: id, attendees: list.map(function (p) { return { name: p.name, band: p.band, age: p.age, shirt: p.shirt, diet: p.diet }; }) },
        { patch: function (res) { upsert(S.d.regs, res.reg, 'Household ID'); delete S.draft[k]; }, ok: 'Saved. The balance is updated.' });
    });
    var rows = list.map(function (p, i) {
      function upd(key) { return function (e) { list[i][key] = e.target.value; touched(); }; }
      var bandSel = h('select', { class: 'in', 'aria-label': 'Age group', disabled: dis, onchange: function (e) {
        list[i].band = e.target.value;
        if (/^\d+$/.test(str(list[i].age).trim()) && bandKey('', list[i].age) !== e.target.value) { list[i].age = ''; ageIn.value = ''; }
        touched();
      } }, bands().map(function (b) { return h('option', { value: b.key, selected: bandKey(p.band, p.age) === b.key }, b.label); }));
      var ageIn = h('input', { class: 'in', value: p.age, placeholder: 'Age', 'aria-label': 'Age', inputmode: 'numeric', disabled: dis, oninput: function (e) {
        list[i].age = e.target.value; list[i].band = bandKey(list[i].band, list[i].age); bandSel.value = list[i].band; touched();
      } });
      return h('div', { class: 'att' },
        h('input', { class: 'in nm', value: p.name, placeholder: 'Name', 'aria-label': 'Name', disabled: dis, oninput: upd('name') }),
        bandSel, ageIn,
        h('input', { class: 'in', value: p.shirt, placeholder: 'Shirt', 'aria-label': 'Shirt size', disabled: dis, oninput: upd('shirt') }),
        h('input', { class: 'in', value: p.diet, placeholder: 'Diet', 'aria-label': 'Dietary need', disabled: dis, oninput: upd('diet') }),
        isAdmin() ? h('button', { class: 'btn sm ghost', type: 'button', title: 'Remove', 'aria-label': 'Remove ' + (p.name || 'person'), onclick: function () { list.splice(i, 1); redraw(list); } }, '✕') : h('span'));
    });
    feeText();
    return h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, 'Who is coming'), note,
      isAdmin() ? h('div', { class: 'acts' }, dirty ? h('button', { class: 'btn sm ghost', type: 'button', onclick: function () { delete S.draft[k]; render(); } }, 'Undo') : null,
        h('button', { class: 'btn sm', type: 'button', onclick: function () { list.push({ name: '', band: 'a23', age: '', shirt: '', diet: '' }); redraw(list); } }, '+ Person'), save) : null),
      h('div', { class: 'att h' }, h('span', null, 'Name'), h('span', null, 'Age group'), h('span', null, 'Age'), h('span', null, 'Shirt'), h('span', null, 'Diet'), h('span')),
      rows.length ? rows : empty('Nobody listed.'),
      h('p', { class: 'note', style: 'margin-top:6px' }, 'Fees go by age on July 2, 2027. A typed age decides the group.'));
  }

  /* ---------- Emails (committee updates, templates, contacts) ---------- */
  function updState(u) {
    var at = str(u['Sent at']).trim();
    if (at && low(at) !== 'sending…') return ['Sent', 'ok'];
    if (at) return ['Sending', 'warn'];
    if (yes(u.Approved)) return str(u['Send on']) > today() ? ['Scheduled ' + day(u['Send on']), 'warn'] : ['Approved', 'warn'];
    return ['Draft', ''];
  }
  function updKey(u) { return str(u.ID).trim() || 'r' + u._row; }
  function findUpd(key) { return S.d.updates.filter(function (u) { return updKey(u) === key; })[0] || null; }
  function audienceOptions() {
    return S.d.lists.audiences.map(function (a) { return [a, a + ' — ' + (AUDIENCE_TEXT[a] || '')]; })
      .concat(S.d.lists.branches.map(function (b) { return [b.toLowerCase(), 'Branch: ' + b]; }));
  }
  function viewEmails(arg) {
    if (arg && arg.indexOf('tpl/') === 0) return templateEditor(arg.slice(4));
    if (arg === 'contacts') return contactsView();
    if (arg) return composer(arg);
    var ups = S.d.updates.slice().sort(function (a, b) { return str(b.Created || b['Sent at']).localeCompare(str(a.Created || a['Sent at'])); });
    return [
      header('Emails', 'Committee updates to the family. Write, preview, send yourself a test, approve, then send.', [
        h('a', { class: 'btn', href: '#emails/contacts' }, 'Contacts (' + S.d.contacts.length + ')'),
        isAdmin() ? h('a', { class: 'btn pri', href: '#emails/new' }, '+ New email') : null]),
      h('div', { class: 'card glass' }, h('h2', null, 'Updates'),
        ups.length ? h('div', { class: 'tw' }, h('table', { class: 't cards' },
          h('thead', null, h('tr', null, ['Subject', 'Audience', 'Status', 'Sent', 'Skipped', 'Created'].map(function (x) { return h('th', null, x); }))),
          h('tbody', null, ups.map(function (u) {
            var st = updState(u);
            return h('tr', { class: 'click', onclick: function () { go('#emails/' + encodeURIComponent(updKey(u))); } },
              td('Subject', [h('a', { href: '#emails/' + encodeURIComponent(updKey(u)), onclick: function (e) { e.stopPropagation(); } }, str(u.Subject) || '(no subject)'), str(u.Failed) ? h('span', { class: 'sub ' + (st[0] === 'Sent' ? '' : 'warn') }, u.Failed) : null], 'first'),
              td('Audience', u.Audience || h('span', { class: 'faint' }, '—')), td('Status', pill(st[0], st[1])),
              td('Sent', u.Sent === '' ? '—' : String(u.Sent), 'num'), td('Skipped', u.Skipped === '' ? '—' : String(u.Skipped), 'num'), td('Created', day(u.Created)));
          })))) : empty('No committee emails yet.')),
      h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, 'Templates'), isAdmin() ? h('div', { class: 'acts' }, h('a', { class: 'btn sm', href: '#emails/tpl/new' }, '+ New template')) : null),
        h('p', { class: 'note' }, 'Reusable emails. Pick one when you write an update. The two "Registration:" rows word the email families get when they register.'),
        h('div', { class: 'list' }, S.d.templates.map(function (t) {
          return h('div', { class: 'item' }, h('div', { class: 'item-h' }, h('a', { href: '#emails/tpl/' + t._row }, t.Name), S.d.lists.tplReserved.indexOf(t.Name) >= 0 ? pill('registration email', '') : null, tplChanged(t) ? pill('changed from default', 'warn') : null), h('div', { class: 'meta' }, t.Subject || h('span', { class: 'faint' }, 'No subject'), t.Notes ? h('span', { class: 'faint' }, t.Notes) : null));
        })))
    ];
  }
  function updFields(k, u) {
    return { ID: u ? str(u.ID) : '', Subject: val(k + 'Subject', u ? str(u.Subject) : ''), Draft: val(k + 'Draft', u ? str(u.Draft) : ''), Notes: val(k + 'Notes', u ? str(u.Notes) : ''),
      Audience: val(k + 'Audience', u ? low(u.Audience) : 'all'), Template: val(k + 'Template', u ? str(u.Template) : ''), 'Send on': val(k + 'Send on', u ? str(u['Send on']) : '') };
  }
  function composer(key) {
    var isNew = key === 'new', u = isNew ? null : findUpd(key);
    if (!isNew && !u) return [header('Email not found', key, h('a', { class: 'btn', href: '#emails' }, '← Emails')), h('div', { class: 'card glass' }, empty('Press Reload; it may have changed in the Sheet.'))];
    var k = 'upd:' + key + ':', st = u ? updState(u) : ['New', ''], sent = st[0] === 'Sent' || st[0] === 'Sending', locked = sent || !isAdmin();
    var cur = updFields(k, u), saved = u ? updFields('__none__', u) : null;
    var dirty = !u || ['Subject', 'Draft', 'Notes', 'Audience', 'Template', 'Send on'].some(function (f) { return str(cur[f]) !== str(saved[f]); });
    var pv = S.preview[key];
    var draftEl = area(k + 'Draft', cur.Draft, { class: 'in tall', disabled: locked || null, placeholder: 'Hi,\n\nWrite the email here. Leave a blank line between paragraphs. "Hi <name>," is added for each family, and the committee sign-off goes at the end.' });
    var tplOptions = [['', 'None']].concat(S.d.templates.filter(function (t) { return S.d.lists.tplReserved.indexOf(t.Name) < 0; }).map(function (t) { return [t.Name, t.Name]; }));
    var tplSel = select(k + 'Template', cur.Template, tplOptions, { disabled: locked || null });
    tplSel.addEventListener('change', function () {
      var t = S.d.templates.filter(function (x) { return x.Name === tplSel.value; })[0];
      if (!t) return;
      if (!str(val(k + 'Subject', cur.Subject)).trim()) S.draft[k + 'Subject'] = str(t.Subject);
      if (!str(val(k + 'Draft', cur.Draft)).trim()) S.draft[k + 'Draft'] = str(t.Body);
      render();
    });
    function payload() { var f = updFields(k, u); if (u) { f._row = u._row; f.match = { Subject: str(u.Subject) }; } return { update: f }; }
    var bSave = h('button', { class: 'btn pri', type: 'button', disabled: !dirty || null }, isNew ? 'Save draft' : 'Save changes');
    bSave.addEventListener('click', function () {
      act(bSave, 'updSave', payload(), { patch: function (res) { upsert(S.d.updates, res.update); clearDraft(k); delete S.preview[key]; S.preview[updKey(res.update)] = null; }, after: function (res) { var nk = updKey(res.update); if (nk !== key) location.replace('#emails/' + encodeURIComponent(nk)); }, ok: 'Saved. Not approved yet.' });
    });
    var bPrev = h('button', { class: 'btn', type: 'button' }, 'Preview');
    bPrev.addEventListener('click', function () {
      bPrev.classList.add('wait'); bPrev.disabled = true;
      op('updPreview', payload()).then(function (res) { bPrev.classList.remove('wait'); bPrev.disabled = false; if (!res.ok) return toast(res.message || 'No preview.', true); S.preview[key] = res; render(); });
    });
    var bTest = h('button', { class: 'btn', type: 'button' }, 'Email me a test');
    bTest.addEventListener('click', function () { act(bTest, 'updTestMe', payload(), { reload: false }); });
    var bAI = h('button', { class: 'btn', type: 'button' }, 'Draft from notes with AI');
    bAI.addEventListener('click', function () {
      var go2 = function () {
        bAI.classList.add('wait'); bAI.disabled = true;
        op('updDraftAI', payload(), 90000).then(function (res) { bAI.classList.remove('wait'); bAI.disabled = false; if (!res.ok) return toast(res.message || 'No draft came back.', true); S.draft[k + 'Draft'] = res.draft; toast('Drafted. Read it and change anything before you save.'); render(); });
      };
      if (str(val(k + 'Draft', cur.Draft)).trim()) ask('Replace the words?', 'The AI draft takes the place of what is in the email box now.', 'Replace').then(function (ok) { if (ok) go2(); }); else go2();
    });
    var bApprove = h('button', { class: 'btn okb', type: 'button', disabled: (dirty || !u) || null, title: dirty ? 'Save first' : '' }, '✓ Approve');
    bApprove.addEventListener('click', function () {
      ask('Approve this email?', 'It goes to "' + cur.Audience + '"' + (pv ? ' (' + plural(pv.count, 'address', 'addresses') + ')' : '') + ' at the next 9 am run' + (cur['Send on'] ? ' on or after ' + day(cur['Send on']) : '') + ', or now if you press Send now.', 'Approve').then(function (ok) {
        if (ok) act(bApprove, 'updApprove', { ID: u.ID, approved: true }, { patch: function (res) { upsert(S.d.updates, res.update); } });
      });
    });
    var bUn = h('button', { class: 'btn', type: 'button' }, 'Take approval off');
    bUn.addEventListener('click', function () { act(bUn, 'updApprove', { ID: u.ID, approved: false }, { patch: function (res) { upsert(S.d.updates, res.update); } }); });
    var bSend = h('button', { class: 'btn pri', type: 'button' }, 'Send now');
    bSend.addEventListener('click', function () {
      op('updPreview', payload()).then(function (res) {
        var n = res && res.ok ? res.count : null;
        ask('Send it now?', (n !== null ? plural(n, 'email') + ' will be queued' : 'It will be queued') + ' for "' + cur.Audience + '". The first ones leave at once; the hourly mail run sends the rest. This cannot be undone.', 'Send now').then(function (ok) {
          if (ok) act(bSend, 'updSendNow', { ID: u.ID }, { timeout: 330000, patch: function (r2) { upsert(S.d.updates, r2.update); } });
        });
      });
    });
    var bDiscard = h('button', { class: 'btn ghost badb', type: 'button' }, 'Throw away');
    bDiscard.addEventListener('click', function () {
      ask('Throw this draft away?', 'Its row in the Updates tab is cleared.', 'Throw away', 'badb').then(function (ok) {
        if (ok) act(bDiscard, 'updDiscard', u.ID ? { ID: u.ID } : { _row: u._row, match: { Subject: str(u.Subject) } }, { patch: function () { S.d.updates = S.d.updates.filter(function (x) { return x !== u; }); clearDraft(k); }, after: function () { location.replace('#emails'); }, ok: 'Thrown away.' });
      });
    });
    function insertField(name) {
      var el = main.querySelector('textarea[data-draft]'); if (!el || el.disabled) return;
      var s = el.selectionStart || el.value.length, e = el.selectionEnd || s, ins = '{{' + name + '}}';
      el.value = el.value.slice(0, s) + ins + el.value.slice(e); S.draft[k + 'Draft'] = el.value; el.focus(); el.setSelectionRange(s + ins.length, s + ins.length);
    }
    draftEl.setAttribute('data-draft', '1');
    var approved = u && yes(u.Approved) && !sent;
    return [
      header(isNew ? 'New email' : str(u.Subject) || '(no subject)', isNew ? 'Saved emails wait in the Updates tab until someone approves them.' : [u.ID, 'created ' + day(u.Created), st[0]].filter(Boolean).join(' · '),
        h('a', { class: 'btn', href: '#emails' }, '← Emails')),
      sent ? h('div', { class: 'tiles' }, tile('Status', h('span', { style: 'font-size:.9rem' }, pill(st[0], st[1]))), tile('Queued', String(u.Sent || 0), 'emails'), tile('Skipped', String(u.Skipped || 0), 'opted out or no email'), tile('Sent at', st[0] === 'Sent' ? when(u['Sent at']) : '…')) : null,
      str(u && u.Failed) ? h('div', { class: 'callout', style: 'margin-bottom:16px' }, u.Failed) : null,
      h('div', { class: 'card glass' },
        h('div', { class: 'form' },
          field('Subject', input(k + 'Subject', cur.Subject, { disabled: locked || null, placeholder: 'Lewis Reunion: ...' }), 'Fields such as {{first name}} work here too.', true),
          field('Who gets it', select(k + 'Audience', cur.Audience, audienceOptions(), { disabled: locked || null })),
          field('Send on', input(k + 'Send on', cur['Send on'], { type: 'date', disabled: locked || null }), 'Blank: the next 9 am run after approval.'),
          field('Template', tplSel, 'Fills a blank subject and email.')),
        h('div', { style: 'margin-top:14px' }, field('Email', draftEl, null, true)),
        locked ? null : h('div', { class: 'mf', 'aria-label': 'Insert a field' }, h('span', { class: 'note' }, 'Insert:'), S.d.lists.mergeFields.map(function (m) { return h('button', { type: 'button', onclick: function () { insertField(m); } }, '{{' + m + '}}'); })),
        locked ? null : h('details', { class: 'fold', style: 'margin-top:12px', open: str(cur.Notes) ? true : null }, h('summary', null, h('span', { class: 'note' }, 'Notes for the AI draft')),
          field('Notes', area(k + 'Notes', cur.Notes, { placeholder: '- hotel block closes June 1\n- shirts ordered in March' }), 'Bullet points of what the email should say. The AI writes the email from them; you read and change it before saving.', true),
          h('div', { class: 'row', style: 'margin-top:8px' }, S.d.hasAI ? bAI : h('span', { class: 'note' }, 'The AI draft needs ANTHROPIC_API_KEY in the Apps Script settings.'))),
        h('div', { class: 'row', style: 'margin-top:16px' },
          bPrev, isAdmin() ? bTest : null, h('span', { class: 'spacer' }),
          isAdmin() && !sent && u && !approved ? bDiscard : null,
          isAdmin() && !sent ? bSave : null,
          isAdmin() && !sent && !approved ? bApprove : null,
          isAdmin() && approved ? bUn : null,
          isAdmin() && approved ? bSend : null),
        dirty && u && !sent && isAdmin() ? h('div', { class: 'note', style: 'margin-top:8px;text-align:right' }, 'Unsaved changes. Save, then approve.') : null),
      pv ? h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, 'Preview'), h('span', { class: 'note' }, 'As the made-up Cousin Lewis household gets it'), h('div', { class: 'acts' }, h('span', { class: 'pill plain' }, plural(pv.count, 'address', 'addresses') + (pv.skipped ? ' · ' + pv.skipped + ' skipped' : '')))),
        pv.problems && pv.problems.length ? h('ul', { class: 'problems' }, pv.problems.map(function (p) { return h('li', null, p); })) : null,
        pv.subject ? h('p', { style: 'margin:10px 0 8px' }, h('span', { class: 'muted' }, 'Subject: '), pv.subject) : null,
        pv.html ? h('iframe', { class: 'preview', sandbox: '', title: 'Email preview', srcdoc: '<!doctype html><meta charset="utf-8"><body style="margin:16px;background:#fff">' + pv.html }) : null) : null
    ];
  }
  function templateEditor(key) {
    var isNew = key === 'new', t = isNew ? null : S.d.templates.filter(function (x) { return String(x._row) === key; })[0];
    if (!isNew && !t) return [header('Template not found', '', h('a', { class: 'btn', href: '#emails' }, '← Emails'))];
    var k = 'tpl:' + key + ':', reserved = t && S.d.lists.tplReserved.indexOf(t.Name) >= 0;
    var b = h('button', { class: 'btn pri', type: 'button' }, 'Save template');
    b.addEventListener('click', function () {
      var tp = { Name: val(k + 'Name', t ? t.Name : ''), Subject: val(k + 'Subject', t ? str(t.Subject) : ''), Body: val(k + 'Body', t ? str(t.Body) : ''), Notes: val(k + 'Notes', t ? str(t.Notes) : '') };
      if (t) { tp._row = t._row; tp.match = { Name: t.Name }; }
      act(b, 'tplSave', { template: tp }, { patch: function (res) { upsert(S.d.templates, res.template); clearDraft(k); }, after: function (res) { location.replace('#emails/tpl/' + res.template._row); }, ok: 'Template saved.' });
    });
    var def = t ? tplDefault(t) : null, changed = t ? tplChanged(t) : false, ref = t ? { _row: t._row, match: { Name: t.Name } } : null;
    var bReset = h('button', { class: 'btn', type: 'button' }, 'Reset to the default wording');
    bReset.addEventListener('click', function () {
      ask('Put this template back?', 'The subject and the email go back to the default wording. What is here now is replaced.', 'Reset').then(function (ok) {
        if (ok) act(bReset, 'tplReset', ref, { patch: function (res) { upsert(S.d.templates, res.template); clearDraft(k); } });
      });
    });
    var bDef = h('button', { class: 'btn', type: 'button' }, def ? 'Make this the default' : 'Save this as the default');
    bDef.addEventListener('click', function () {
      ask('Make this wording the default?', 'Reset will bring this template back to what is saved now. Save your changes first: the default is taken from the saved template, not from what is typed here.', 'Make it the default').then(function (ok) {
        if (ok) act(bDef, 'tplDefault', ref, { patch: function (res) { S.d.defaults = res.defaults; } });
      });
    });
    return [
      header(isNew ? 'New template' : t.Name, reserved ? 'This row words the registration email. Its Household ID, codes, link, fees and hotel lines are added by the script.' : 'Use {{fields}} for each family’s details.', h('a', { class: 'btn', href: '#emails' }, '← Emails')),
      h('div', { class: 'card glass' }, h('div', { class: 'form' },
        field('Name', input(k + 'Name', t ? t.Name : '', { disabled: reserved || null })),
        reserved ? null : field('Subject', input(k + 'Subject', t ? str(t.Subject) : ''), null),
        field('Body', area(k + 'Body', t ? str(t.Body) : '', { class: 'in tall' }), reserved ? 'Leave blank to use the built-in wording.' : 'Fields: ' + S.d.lists.mergeFields.map(function (m) { return '{{' + m + '}}'; }).join(' '), true),
        field('Notes', input(k + 'Notes', t ? str(t.Notes) : ''), 'For the committee; never sent.', true)),
        t ? h('p', { class: 'note', style: 'margin-top:12px' }, !def ? 'This template has no default yet, so it cannot be reset.' :
          changed ? 'This wording differs from the default (set by ' + whoShort(def.by) + (def.on ? ', ' + day(def.on) : '') + ').' : 'This wording is the default.') : null,
        isAdmin() ? h('div', { class: 'row', style: 'margin-top:12px' }, t && def && changed ? bReset : null, t && isSuper() && (!def || changed) ? bDef : null, h('span', { class: 'spacer' }), b) : null)
    ];
  }
  function tplDefault(t) { var d = S.d.defaults && S.d.defaults.tpl; return (d && d[low(t.Name).replace(/\s+/g, ' ')]) || null; }
  function tplChanged(t) { var d = tplDefault(t); return !!d && (str(t.Subject) !== str(d.subject) || str(t.Body) !== str(d.body)); }
  function whoShort(w) { return str(w).replace(/\s*<.*>$/, '') || 'setup'; }
  function contactsView() {
    var q = low(S.f.ctSearch), list = S.d.contacts.filter(function (c) { return !q || [c.First, c.Last, c.Email, c.Branch, c.Notes].join(' ').toLowerCase().indexOf(q) >= 0; });
    var editing = S.f.ctEdit;
    return [
      header('Contacts', 'Relatives to reach before they register. Audiences everyone, contacts and unregistered use this list.', [h('a', { class: 'btn', href: '#emails' }, '← Emails'),
        isAdmin() ? h('button', { class: 'btn pri', type: 'button', onclick: function () { S.f.ctEdit = 'new'; render(); } }, '+ Add contact') : null]),
      editing ? contactForm(editing === 'new' ? null : S.d.contacts.filter(function (c) { return c._row === editing; })[0]) : null,
      h('div', { class: 'card glass' }, h('div', { class: 'row', style: 'margin-bottom:10px' }, searchBox('ctSearch', 'Search contacts')),
        list.length ? h('div', { class: 'tw' }, h('table', { class: 't cards' }, h('thead', null, h('tr', null, ['Name', 'Email', 'Branch', 'Notes', 'Mail', ''].map(function (x) { return h('th', null, x); }))),
          h('tbody', null, list.map(function (c) {
            return h('tr', null, td('Name', (str(c.First) + ' ' + str(c.Last)).trim() || '—', 'first'), td('Email', c.Email), td('Branch', c.Branch), td('Notes', c.Notes),
              td('Mail', yes(c['Mail opt-out']) ? pill('opted out', 'bad') : pill('ok', 'ok')), td('', isAdmin() ? h('button', { class: 'btn sm', type: 'button', onclick: function () { S.f.ctEdit = c._row; render(); window.scrollTo(0, 0); } }, 'Edit') : null));
          })))) : empty('No contacts yet.'))
    ];
  }
  function contactForm(c) {
    var k = 'ct:' + (c ? c._row : 'new') + ':', b = h('button', { class: 'btn pri', type: 'button' }, 'Save contact');
    b.addEventListener('click', function () {
      var x = { First: val(k + 'First', c ? str(c.First) : ''), Last: val(k + 'Last', c ? str(c.Last) : ''), Email: val(k + 'Email', c ? str(c.Email) : ''), Branch: val(k + 'Branch', c ? str(c.Branch) : ''), Notes: val(k + 'Notes', c ? str(c.Notes) : ''), 'Mail opt-out': val(k + 'opt', c ? yes(c['Mail opt-out']) : false) };
      if (c) { x._row = c._row; x.match = { Email: str(c.Email) }; }
      act(b, 'contactSave', { contact: x }, { patch: function (res) { upsert(S.d.contacts, res.contact); clearDraft(k); S.f.ctEdit = null; }, ok: 'Contact saved.' });
    });
    return h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, c ? 'Edit contact' : 'Add a contact'), h('div', { class: 'acts' }, h('button', { class: 'btn sm ghost', type: 'button', onclick: function () { S.f.ctEdit = null; clearDraft(k); render(); } }, 'Cancel'))),
      h('div', { class: 'form' }, field('First', input(k + 'First', c ? str(c.First) : '')), field('Last', input(k + 'Last', c ? str(c.Last) : '')), field('Email', input(k + 'Email', c ? str(c.Email) : '', { type: 'email' })),
        field('Branch', input(k + 'Branch', c ? str(c.Branch) : '')), field('Notes', input(k + 'Notes', c ? str(c.Notes) : ''), null, true)),
      h('div', { class: 'row', style: 'margin-top:12px' }, check(k + 'opt', c ? yes(c['Mail opt-out']) : false, 'Opted out (replied STOP)'), h('span', { class: 'spacer' }), b));
  }

  /* ---------- Requests ---------- */
  function viewRequests() {
    var st = S.f.reqStatus || 'active', src = S.f.reqSource || 'all', all = S.d.requests.slice().reverse();
    var shown = all.filter(function (q) {
      var s = str(q.Status).trim() || 'Open';
      if (st === 'active' && !/^(open|in progress)$/i.test(s)) return false;
      if (st !== 'active' && st !== 'all' && s !== st) return false;
      return src === 'all' || low(q.Source) === src;
    });
    var cnt = function (f) { return all.filter(f).length; };
    return [
      header('Requests', 'Changes asked for by the committee and by families (from My Registration on the website).', isAdmin() ? h('button', { class: 'btn pri', type: 'button', onclick: function () { S.f.reqAdd = !S.f.reqAdd; render(); } }, '+ New request') : null),
      S.f.reqAdd && isAdmin() ? reqForm() : null,
      h('div', { class: 'card glass' },
        h('div', { class: 'row', style: 'margin-bottom:12px;gap:14px' },
          chips('reqStatus', [['active', 'Open and in progress', cnt(function (q) { return /^(open|in progress)$/i.test(str(q.Status).trim() || 'Open'); })], ['Done', 'Done'], ['Won’t do', 'Won’t do'], ['all', 'All', all.length]], 'active'),
          chips('reqSource', [['all', 'Everyone'], ['family', 'Families', cnt(function (q) { return low(q.Source) === 'family'; })], ['committee', 'Committee', cnt(function (q) { return low(q.Source) === 'committee'; })]], 'all')),
        shown.length ? h('div', { class: 'list' }, shown.map(reqItem)) : empty('Nothing here.'))
    ];
  }
  function reqForm() {
    var k = 'req:new:', b = h('button', { class: 'btn pri', type: 'button' }, 'Add request');
    b.addEventListener('click', function () {
      act(b, 'reqAdd', { request: { Area: val(k + 'Area', 'Website'), Request: val(k + 'Request', ''), 'Household ID': val(k + 'hh', ''), 'Assigned to': val(k + 'to', '') } },
        { patch: function (res) { S.d.requests.push(res.request); clearDraft(k); S.f.reqAdd = false; }, ok: 'Request added.' });
    });
    return h('div', { class: 'card glass' }, h('h2', null, 'New request'), h('div', { class: 'form', style: 'margin-top:10px' },
      field('Area', select(k + 'Area', 'Website', S.d.lists.requestAreas)), field('Household (optional)', select(k + 'hh', '', [['', 'None']].concat(householdOptions()))),
      field('Assigned to', input(k + 'to', '', { placeholder: 'Who will do it' })),
      field('What should change', area(k + 'Request', '', { placeholder: 'Change the hotel cutoff to June 1 on the Reunion page.' }), null, true)),
      h('div', { class: 'row end', style: 'margin-top:12px' }, b));
  }
  function reqItem(q) {
    var k = 'rq:' + (q.ID || q._row) + ':', reg = q['Household ID'] ? regById(q['Household ID']) : null, fam = low(q.Source) === 'family';
    var s = str(q.Status).trim() || 'Open', ref = q.ID ? { ID: q.ID } : { _row: q._row, match: { Request: str(q.Request) } };
    var save = h('button', { class: 'btn sm', type: 'button' }, 'Save');
    function send(emailReply, btn) {
      var p = Object.assign({ Status: val(k + 'Status', s), 'Assigned to': val(k + 'to', str(q['Assigned to'])), Reply: val(k + 'Reply', str(q.Reply)), emailReply: emailReply }, ref);
      act(btn, 'reqSet', p, { patch: function (res) { upsert(S.d.requests, res.request); clearDraft(k); } });
    }
    save.addEventListener('click', function () { send(false, save); });
    var mail = h('button', { class: 'btn sm pri', type: 'button' }, 'Save and email reply');
    mail.addEventListener('click', function () {
      if (!str(val(k + 'Reply', str(q.Reply))).trim()) return toast('Write the reply first.', true);
      ask('Email this reply?', 'It goes to ' + (reg ? reg.Email : 'the household') + ' with their request quoted.', 'Send').then(function (ok) { if (ok) send(true, mail); });
    });
    return h('div', { class: 'item' },
      h('div', { class: 'item-h' }, h('b', null, q.ID || 'Row ' + q._row), pill(fam ? 'family' : 'committee', 'plain'), h('span', null, q.Area || ''),
        reg ? h('a', { href: '#households/' + encodeURIComponent(reg['Household ID']) }, hhName(reg)) : h('span', null, q.From || ''),
        h('span', { class: 'faint' }, day(q.Created)), h('span', { class: 'right' }, pill(s, /done/i.test(s) ? 'ok' : /won/i.test(s) ? '' : 'warn'))),
      h('div', { class: 'pre', style: 'margin:8px 0' }, q.Request),
      q.Replied ? h('div', { class: 'meta ok' }, 'Replied ' + q.Replied) : null,
      isAdmin() ? h('div', { class: 'form', style: 'margin-top:8px' },
        field('Status', select(k + 'Status', s, S.d.lists.requestStatuses)), field('Assigned to', input(k + 'to', str(q['Assigned to']))),
        field(fam ? 'Reply to the family' : 'Note', area(k + 'Reply', str(q.Reply), { placeholder: fam ? 'Written as an email to them. "Hi <name>," and the sign-off are added.' : 'What was done' }), null, true),
        h('div', { class: 'row end wide' }, save, fam && reg ? mail : null)) : (q.Reply ? h('div', { class: 'meta pre' }, 'Reply: ' + q.Reply) : null));
  }

  /* ---------- Money ---------- */
  function viewMoney() {
    var m = S.d.money, mi = m.moneyIn, mo = m.moneyOut, sec = S.f.moneyForm;
    return [
      header('Money', 'Every dollar names who holds it. Payments are money in; expenses and transfers are recorded here.', isAdmin() ? [
        h('button', { class: 'btn', type: 'button', onclick: function () { S.f.moneyForm = sec === 'holder' ? null : 'holder'; render(); } }, '+ Holder'),
        h('button', { class: 'btn', type: 'button', onclick: function () { S.f.moneyForm = sec === 'xfer' ? null : 'xfer'; render(); } }, '+ Transfer'),
        h('button', { class: 'btn pri', type: 'button', onclick: function () { S.f.moneyForm = sec === 'exp' ? null : 'exp'; render(); } }, '+ Expense')] : null),
      sec && isAdmin() ? moneyForm(sec) : null,
      h('div', { class: 'tiles' }, tile('Cash on hand', money(m.cash), 'confirmed in minus paid out'), tile('Confirmed in', money(mi.confirmed), null, null, 'ok'),
        tile('Waiting', money(mi.waiting), plural(mi.waitingCount, 'payment'), '#payments', mi.waitingCount ? 'warn' : ''), tile('Paid out', money(mo.paid)), tile('Planned', money(mo.planned)),
        tile('Budget left', mo.left === null ? '—' : money(mo.left), mo.budget === null ? 'no budget set' : 'of ' + money(mo.budget), null, mo.left !== null && mo.left < 0 ? 'bad' : '')),
      h('div', { class: 'card glass' }, h('h2', null, 'Who holds what'),
        m.holders.length ? h('div', { class: 'tw' }, h('table', { class: 't cards' },
          h('thead', null, h('tr', null, ['Holder', 'Received', 'Transfers in', 'Transfers out', 'Spent', 'Holds now'].map(function (x, i) { return h('th', { class: i ? 'r' : null }, x); }))),
          h('tbody', null, m.holders.map(function (x) {
            return h('tr', null, td('Holder', [x.name, x.blank ? h('span', { class: 'sub warn' }, 'Fill in Received by, Paid by, From or To') : !x.listed ? h('span', { class: 'sub warn' }, 'Not on the Holders list') : null], 'first'),
              td('Received', money(x.received), 'r num'), td('Transfers in', money(x.xin), 'r num'), td('Transfers out', money(x.xout), 'r num'), td('Spent', money(x.spent), 'r num'),
              td('Holds now', h('b', { class: x.holds < 0 ? 'bad' : '' }, x.holds < 0 ? 'Owed back ' + money(-x.holds) : money(x.holds)), 'r num'));
          })))) : empty('Nobody yet. Add each person who receives or spends reunion money with + Holder.')),
      budgetCard(),
      h('div', { class: 'card glass' }, h('h2', null, 'Expenses'), expensesTable()),
      h('div', { class: 'grid2' },
        h('div', { class: 'card glass' }, h('h2', null, 'Transfers'), S.d.transfers.length ? h('div', { class: 'list' }, S.d.transfers.slice().reverse().map(function (t) {
          return h('div', { class: 'item' }, h('div', { class: 'item-h' }, h('span', { class: 'amt num' }, money(t.Amount)), h('span', null, str(t.From) + ' → ' + str(t.To)), h('span', { class: 'faint' }, day(t.Date))), t.Note ? h('div', { class: 'meta' }, t.Note) : null);
        })) : empty('No transfers yet.')),
        h('div', { class: 'card glass' }, h('h2', null, 'Needs a look'), (m.stale.length || m.noReceipt.length) ? h('div', { class: 'list' },
          m.stale.map(function (p) { return h('div', { class: 'item' }, h('div', { class: 'item-h' }, h('span', { class: 'warn' }, 'Waiting 3+ days'), h('a', { href: '#payments' }, str(p.Household) || str(p['Household ID'])), h('span', { class: 'num' }, money(p.Amount)))); }),
          m.noReceipt.map(function (x) { return h('div', { class: 'item' }, h('div', { class: 'item-h' }, h('span', { class: 'warn' }, 'No receipt link'), h('span', null, str(x.What) || str(x.Vendor) || 'Expense'), h('span', { class: 'num' }, money(x.Amount)))); })) : empty('Nothing. Payments are settled and paid expenses have receipts.'))),
      h('div', { class: 'card glass', style: 'margin-top:16px' }, h('h2', null, 'Holders'), S.d.holders.length ? h('div', { class: 'tw' }, h('table', { class: 't cards' }, h('thead', null, h('tr', null, ['Name', 'Methods', 'Email', 'Notes'].map(function (x) { return h('th', null, x); }))),
        h('tbody', null, S.d.holders.map(function (x) { return h('tr', null, td('Name', x.Name, 'first'), td('Methods', x.Methods), td('Email', x.Email), td('Notes', x.Notes)); })))) : empty('Nobody on the Holders tab yet.'),
        h('p', { class: 'note', style: 'margin-top:8px' }, 'Methods (such as "Zelle, Cash App") let a reported payment fill in Received by on its own.'))
    ];
  }
  function expensesTable() {
    var list = S.d.expenses.slice().reverse();
    if (!list.length) return empty('No expenses yet.');
    return h('div', { class: 'tw' }, h('table', { class: 't cards' }, h('thead', null, h('tr', null, ['What', 'Category', 'Amount', 'Status', 'Paid by', 'Receipt', ''].map(function (x, i) { return h('th', { class: i === 2 ? 'r' : null }, x); }))),
      h('tbody', null, list.map(function (x) {
        var planned = /^planned$/i.test(str(x.Status).trim()), b = h('button', { class: 'btn sm', type: 'button' }, 'Mark paid');
        b.addEventListener('click', function () { act(b, 'expSave', { item: { _row: x._row, match: { What: str(x.What), Amount: x.Amount }, Status: 'Paid' } }, { patch: function (res) { upsert(S.d.expenses, res.item); S.d.money = res.money; } }); });
        return h('tr', null, td('What', [str(x.What) || '—', h('span', { class: 'sub' }, [day(x.Date), x.Vendor, x.Note].filter(Boolean).join(' · '))], 'first'), td('Category', x.Category),
          td('Amount', money(x.Amount), 'r num'), td('Status', pill(planned ? 'Planned' : 'Paid', planned ? 'warn' : 'ok')), td('Paid by', x['Paid by'] || h('span', { class: 'warn' }, 'not filled in')),
          td('Receipt', /^https:\/\//i.test(str(x.Receipt)) ? h('a', { href: x.Receipt, target: '_blank', rel: 'noopener noreferrer' }, 'Open ↗') : h('span', { class: planned ? 'faint' : 'warn' }, '—')),
          td('', planned && isAdmin() ? b : null));
      }))));
  }
  function budgetCard() {
    var cats = S.d.money.moneyOut.categories;
    return h('div', { class: 'card glass' }, h('h2', null, 'Budget by category'), cats.length ? h('div', { class: 'tw' }, h('table', { class: 't cards' },
      h('thead', null, h('tr', null, ['Category', 'Budget', 'Paid', 'Planned', 'Left'].map(function (x, i) { return h('th', { class: i ? 'r' : null }, x); }))),
      h('tbody', null, cats.map(function (c) {
        var k = 'bud:' + c.name, inp = input(k, c.budget === null ? '' : String(c.budget), { inputmode: 'decimal', style: 'max-width:110px;text-align:right;padding:5px 8px', 'aria-label': 'Budget for ' + c.name });
        inp.addEventListener('change', function () { act(null, 'budgetSet', { category: c.name, budget: inp.value }, { patch: function (res) { S.d.money = res.money; S.d.budget = res.budget; delete S.draft[k]; }, ok: 'Budget saved.' }); });
        return h('tr', null, td('Category', c.name + (c.listed ? '' : ' (not on Budget tab)'), 'first'), td('Budget', isAdmin() ? inp : money(c.budget), 'r'), td('Paid', money(c.paid), 'r num'), td('Planned', money(c.planned), 'r num'),
          td('Left', h('span', { class: c.left !== null && c.left < 0 ? 'bad' : '' }, c.left === null ? '—' : money(c.left)), 'r num'));
      })))) : empty('No categories yet.'));
  }
  function moneyForm(kind) {
    var k = 'mf:' + kind + ':', holders = [''].concat(S.d.holders.map(function (x) { return x.Name; })), cats = [''].concat(S.d.budget.map(function (b) { return b.Category; }));
    var opName = kind === 'exp' ? 'expSave' : kind === 'xfer' ? 'xferSave' : 'holderSave', listKey = kind === 'exp' ? 'expenses' : kind === 'xfer' ? 'transfers' : 'holders';
    var defs = kind === 'exp' ? [['Date', 'date', today()], ['What', 'text', ''], ['Vendor', 'text', ''], ['Category', cats, ''], ['Amount', 'decimal', ''], ['Status', S.d.lists.expenseStatuses, 'Paid'], ['Paid by', holders, ''], ['Receipt', 'url', ''], ['Note', 'text', '']]
      : kind === 'xfer' ? [['Date', 'date', today()], ['From', holders, ''], ['To', holders, ''], ['Amount', 'decimal', ''], ['Note', 'text', '']]
        : [['Name', 'text', ''], ['Methods', 'text', ''], ['Email', 'email', ''], ['Notes', 'text', '']];
    var b = h('button', { class: 'btn pri', type: 'button' }, 'Save');
    b.addEventListener('click', function () {
      var item = {}; defs.forEach(function (d) { item[d[0]] = val(k + d[0], d[2]); });
      act(b, opName, { item: item }, { patch: function (res) { S.d[listKey].push(res.item); if (res.money) S.d.money = res.money; clearDraft(k); S.f.moneyForm = null; }, ok: 'Saved.' });
    });
    var title = kind === 'exp' ? 'Add an expense' : kind === 'xfer' ? 'Add a transfer' : 'Add a holder';
    var hint = kind === 'exp' ? 'Money spent, or planned. Receipt: a link to the photo or PDF in Drive.' : kind === 'xfer' ? 'Money handed between holders, a bank deposit (add the account as a holder), or paying someone back.' : 'Someone who receives or spends reunion money. Methods such as "Zelle, Cash App".';
    return h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, title), h('span', { class: 'note' }, hint), h('div', { class: 'acts' }, h('button', { class: 'btn sm ghost', type: 'button', onclick: function () { S.f.moneyForm = null; render(); } }, 'Cancel'))),
      h('div', { class: 'form' }, defs.map(function (d) {
        var el = Array.isArray(d[1]) ? select(k + d[0], d[2], d[1].map(function (x) { return [x, x || 'Choose…']; })) : input(k + d[0], d[2], { type: d[1] === 'decimal' ? 'text' : d[1], inputmode: d[1] === 'decimal' ? 'decimal' : null, placeholder: d[0] === 'Receipt' ? 'https://drive.google.com/...' : null });
        return field(d[0], el, null, d[0] === 'Note' || d[0] === 'Notes');
      })), h('div', { class: 'row end', style: 'margin-top:12px' }, b));
  }

  /* ---------- Mail log ---------- */
  function mailTone(s) { s = low(s); return s === 'sent' ? 'ok' : s === 'failed' ? 'bad' : 'warn'; }
  function viewMail() {
    var m = S.d.mail, f = S.f.mailFilter || 'all', kind = S.f.mailKind || '';
    var kinds = []; m.rows.forEach(function (r) { if (r.Kind && kinds.indexOf(r.Kind) < 0) kinds.push(r.Kind); });
    var rows = m.rows.filter(function (r) { return (f === 'all' || low(r.Status) === f) && (!kind || r.Kind === kind); });
    var drain = h('button', { class: 'btn pri', type: 'button' }, 'Send queued mail now');
    drain.addEventListener('click', function () { act(drain, 'mailDrain', {}, { timeout: 150000 }); });
    var c = m.counts;
    return [
      header('Mail log', 'Every email the site has sent or is waiting to send (the MailQueue tab). The newest 200 are shown.', isAdmin() ? drain : null),
      h('div', { class: 'tiles' }, tile('Sent', String(c.Sent || 0), null, null, 'ok'), tile('Queued', String((c.Queued || 0) + (c.Sending || 0)), 'the hourly run sends these', null, (c.Queued || 0) ? 'warn' : ''), tile('Failed', String(c.Failed || 0), '20 tries without luck', null, c.Failed ? 'bad' : '')),
      h('div', { class: 'card glass' },
        h('div', { class: 'row', style: 'margin-bottom:10px;gap:14px' }, chips('mailFilter', [['all', 'All'], ['queued', 'Queued'], ['sending', 'Sending'], ['sent', 'Sent'], ['failed', 'Failed']], 'all'),
          kinds.length > 1 ? h('select', { class: 'in', style: 'max-width:180px', 'aria-label': 'Kind', onchange: function (e) { S.f.mailKind = e.target.value; render(); } }, h('option', { value: '' }, 'Every kind'), kinds.map(function (k) { return h('option', { value: k, selected: k === kind }, k); })) : null),
        rows.length ? h('div', { class: 'tw' }, h('table', { class: 't cards' }, h('thead', null, h('tr', null, ['To', 'Subject', 'Kind', 'Status', 'When', 'Route or error', ''].map(function (x) { return h('th', null, x); }))),
          h('tbody', null, rows.map(function (r) {
            var retry = null;
            if (low(r.Status) === 'failed' && isAdmin()) { retry = h('button', { class: 'btn sm', type: 'button' }, 'Retry'); retry.addEventListener('click', function () { act(retry, 'mailRetry', { row: r._row, key: r.Key }, { ok: 'Queued again.' }); }); }
            return h('tr', null, td('To', [r.To, r['Household ID'] ? h('span', { class: 'sub' }, r['Household ID']) : null], 'first'), td('Subject', r.Subject), td('Kind', r.Kind), td('Status', pill(r.Status || '—', mailTone(r.Status))),
              td('When', when(r.Sent || r.Queued)), td('Route or error', h('span', { class: low(r.Status) === 'failed' ? 'bad' : 'faint' }, r['Last error'] || r.Via || '')), td('', retry));
          })))) : empty('Nothing here.'))
    ];
  }

  /* ---------- Settings ---------- */
  var CFG_GROUPS = [
    ['Fees by age on July 2, 2027', [['feeAdult', '23 and older'], ['feeYouth', '16 to 22'], ['feeChild', '4 to 15'], ['feeInfant', '3 and under']], 'All four must be numbers (0 = free) for totals and balances to show.'],
    ['Payment dates', [['firstPayment', 'First payment by'], ['secondPayment', 'Second payment by'], ['deadline', 'Balance due by']], 'The payment plan in emails. The website shows only the balance date.'],
    ['Ways to pay', [['zelle', 'Zelle'], ['cashapp', 'Cash App'], ['venmo', 'Venmo'], ['paypal', 'PayPal'], ['verifier', 'Who confirms payments']], 'Shown on My Registration and in the registration email.'],
    ['Hotel', [['roomBlock', 'Room block note']], 'Under the group-rate codes on the site and in the registration email.'],
    ['Mail', [['notifyCommittee', 'Email the committee about each registration and request'], ['notifyTo', 'Also send those to (addresses, commas between)'], ['treasurerEmail', 'Treasurer (money report every Monday)']], 'The heads-ups always go to the committee address; list anyone else who should get their own copy.'],
    ['Website', [['siteLive', 'Private links in email (site is live)'], ['openRegistration', 'Register without the family code']], 'Private links, Yes: registration emails carry each household’s private link; No: a plain receipt. Register without the family code, Yes: anyone with the website address can register; No: registering needs the family code. Family links and QR codes work either way.']
  ];
  var CFG_LABELS = {};
  CFG_GROUPS.forEach(function (g) { g[1].forEach(function (f) { CFG_LABELS[f[0]] = f[1]; }); });
  var CFG_YN = ['siteLive', 'notifyCommittee', 'openRegistration'];
  /* A setting as the text the defaults are kept in: Yes or No, a fee as a plain number, anything else trimmed. */
  function cfgText(key, v) {
    if (CFG_YN.indexOf(key) >= 0) return yes(v) ? 'Yes' : 'No';
    var t = str(v).trim();
    if (/^fee/.test(key) && t !== '' && !isNaN(Number(t.replace(/[$,\s]/g, '')))) t = String(Number(t.replace(/[$,\s]/g, '')));
    return t;
  }
  function cfgDefault(key) { var d = S.d.defaults && S.d.defaults.cfg; return (d && d[key]) || null; }
  function cfgChanged(key) { var d = cfgDefault(key); return !!d && cfgText(key, S.d.cfg[key]) !== str(d.value); }
  function changedKeys() { return (S.d.lists.cfgKeys || []).filter(cfgChanged); }
  function showVal(v) { return str(v) === '' ? '(blank)' : str(v); }
  function setCfg(key, value) {
    S.d.cfg[key] = value; delete S.draft['cfg:' + key];
    if (/^fee/.test(key)) bands().forEach(function (bd) { if ({ a23: 'feeAdult', y16: 'feeYouth', c4: 'feeChild', i0: 'feeInfant' }[bd.key] === key) bd.fee = num(value); });
  }
  function resetCfg(btn, key) {
    var d = cfgDefault(key), label = CFG_LABELS[key] || key;
    ask('Reset ' + label + '?', 'It goes from ' + showVal(cfgText(key, S.d.cfg[key])) + ' back to the default, ' + showVal(d.value) + '.' + (/^fee/.test(key) ? ' Every household’s total and balance is worked out again.' : ''), 'Reset').then(function (ok) {
      if (ok) act(btn, 'cfgReset', { key: key }, { patch: function (res) { setCfg(key, res.value); } });
    });
  }
  function viewSettings(arg) {
    if (arg === 'defaults') return viewDefaults();
    var cfg = S.d.cfg, admin = isAdmin(), nCh = changedKeys().length;
    return [
      header('Settings', 'The Config tab and the people who can sign in here. The family code and the site address stay in the Sheet.',
        h('a', { class: 'btn', href: '#settings/defaults' }, 'Defaults and resets', nCh ? h('span', { class: 'badge warn', style: 'margin-left:8px' }, String(nCh)) : null)),
      admin && S.d.familyLink ? h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, 'Family link'), h('span', { class: 'note' }, 'The link the committee shares with relatives. Changing the family code in the Sheet retires it.')),
        h('div', { class: 'row' }, h('div', { class: 'linkbox', style: 'flex:1' }, S.d.familyLink), h('button', { class: 'btn', type: 'button', onclick: function () { copy(S.d.familyLink); } }, 'Copy'))) : null,
      h('div', { class: 'grid2' }, CFG_GROUPS.map(function (g) {
        return h('div', { class: 'card glass' }, h('h2', null, g[0]), g[2] ? h('p', { class: 'note' }, g[2]) : null,
          h('div', { class: 'stack', style: 'margin-top:10px' }, g[1].map(function (f) { return cfgField(f[0], f[1], cfg[f[0]]); })));
      })),
      h('div', { class: 'card glass', style: 'margin-top:16px' }, h('h2', null, 'Read only'), h('dl', { class: 'kv' },
        ['email', 'siteUrl', 'mailFrom', 'mailFromName'].map(function (k) { return [h('dt', null, k), h('dd', null, str(cfg[k]) || '—')]; }))),
      admin ? adminsCard() : null,
      h('div', { class: 'card glass', style: 'margin-top:16px' }, h('div', { class: 'card-h' }, h('h2', null, 'Posts on the site'), h('span', { class: 'note' }, 'Adding, showing and hiding posts is under Site data.'), h('div', { class: 'acts' }, h('a', { class: 'btn sm', href: '#data/posts' }, 'Site data → Posts'))))
    ];
  }

  /* ---------- Settings: defaults and resets ---------- */
  function viewDefaults() {
    var keys = S.d.lists.cfgKeys || [], ch = changedKeys(), admin = isAdmin(), sup = isSuper();
    var bAll = h('button', { class: 'btn pri', type: 'button' }, 'Reset all settings to the defaults');
    bAll.addEventListener('click', function () {
      ask('Reset ' + plural(ch.length, 'setting') + '?', h('div', null, h('p', null, 'These go back to their defaults. Every household’s total and balance is worked out again.'),
        h('ul', { class: 'difflist' }, ch.map(function (k) { return h('li', null, h('b', null, CFG_LABELS[k] || k), ': ' + showVal(cfgText(k, S.d.cfg[k])) + ' → ' + showVal(cfgDefault(k).value)); }))), 'Reset all').then(function (ok) {
        if (ok) act(bAll, 'cfgResetAll', {}, { patch: function (res) { Object.keys(res.values || {}).forEach(function (k) { setCfg(k, res.values[k]); }); } });
      });
    });
    var bAdopt = h('button', { class: 'btn', type: 'button' }, 'Make the current settings the defaults');
    bAdopt.addEventListener('click', function () {
      ask('Make the current settings the defaults?', h('div', null, h('p', null, 'From now on, Reset brings a setting back to what it is today. The old defaults stay in History.'),
        ch.length ? h('ul', { class: 'difflist' }, ch.map(function (k) { return h('li', null, h('b', null, CFG_LABELS[k] || k), ': default ' + showVal(cfgDefault(k).value) + ' → ' + showVal(cfgText(k, S.d.cfg[k]))); })) : null), 'Make them the defaults').then(function (ok) {
        if (ok) act(bAdopt, 'defAdopt', {}, { patch: function (res) { S.d.defaults = res.defaults; } });
      });
    });
    var tpls = S.d.templates || [], tplCh = tpls.filter(tplChanged);
    return [
      header('Defaults and resets', 'What every setting and template was to begin with, what it is now, and who changed it.', h('a', { class: 'btn', href: '#settings' }, '← Settings')),
      h('div', { class: 'tiles' },
        tile('Settings changed', String(ch.length), 'of ' + keys.length + ' settings', null, ch.length ? 'warn' : 'ok'),
        tile('Templates changed', String(tplCh.length), 'of ' + tpls.length + ' templates', null, tplCh.length ? 'warn' : 'ok'),
        tile('Your access', S.me.level, sup ? 'You can change the defaults' : admin ? 'You can reset to the defaults' : 'View only')),
      h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, 'Settings'),
        h('span', { class: 'note' }, sup ? 'The defaults live on the Defaults tab of the Sheet. Any Admin can reset to them. Only you can change them.' : 'The starting values. Any Admin can put a setting back to its default.'),
        h('div', { class: 'acts' }, sup && ch.length ? bAdopt : null, admin && ch.length ? bAll : null)),
        h('div', { class: 'tw' }, h('table', { class: 't cards' }, h('thead', null, h('tr', null, ['Setting', 'Default', 'Now', 'Last changed', ''].map(function (x) { return h('th', null, x); }))),
          h('tbody', null, keys.map(function (k) {
            var d = cfgDefault(k) || { value: '', by: '', on: '' }, now = cfgText(k, S.d.cfg[k]), diff = cfgChanged(k), last = S.d.cfgLast && S.d.cfgLast[k];
            var bR = h('button', { class: 'btn sm', type: 'button' }, 'Reset'); bR.addEventListener('click', function () { resetCfg(bR, k); });
            var bD = h('button', { class: 'btn sm ghost', type: 'button', title: 'Make what it is now the default' }, 'Make default');
            bD.addEventListener('click', function () {
              ask('Change the default for ' + (CFG_LABELS[k] || k) + '?', 'The default goes from ' + showVal(d.value) + ' to ' + showVal(now) + '.', 'Change the default').then(function (ok) {
                if (ok) act(bD, 'defSet', { key: k }, { patch: function (res) { S.d.defaults.cfg[k] = res.def; } });
              });
            });
            return h('tr', { class: diff ? 'diff' : null },
              td('Setting', [CFG_LABELS[k] || k, h('span', { class: 'sub' }, k)], 'first'),
              td('Default', [showVal(d.value), h('span', { class: 'sub' }, d.builtin ? 'built in' : 'set by ' + whoShort(d.by) + (d.on ? ', ' + day(d.on) : ''))]),
              td('Now', diff ? [h('b', null, showVal(now)), ' ', pill('changed', 'warn')] : h('span', { class: 'faint' }, 'same')),
              td('Last changed', last ? [whoShort(last.who) + ', ' + when(last.when), h('span', { class: 'sub' }, last.detail)] : h('span', { class: 'faint' }, '—')),
              td('', diff && admin ? h('div', { class: 'row end' }, sup ? bD : null, bR) : null));
          })))),
        h('p', { class: 'note', style: 'margin-top:10px' }, 'The family code, the site address, the sender address and the photo folder are not here: they can only be changed in the Sheet.')),
      h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, 'Email templates'), h('span', { class: 'note' }, sup ? 'Open a template to see its wording, reset it, or make its wording the default.' : 'Open a template to see its wording or reset it.')),
        tpls.length ? h('div', { class: 'list' }, tpls.map(function (t) {
          var d = tplDefault(t), diff = tplChanged(t);
          return h('div', { class: 'item' }, h('div', { class: 'item-h' }, h('a', { href: '#emails/tpl/' + t._row }, t.Name),
            h('span', { class: 'right' }, !d ? pill('no default yet', '') : diff ? pill('changed', 'warn') : pill('default', 'ok'))),
            d ? h('div', { class: 'meta' }, h('span', { class: 'faint' }, 'Default set by ' + whoShort(d.by) + (d.on ? ', ' + day(d.on) : ''))) : null);
        })) : empty('No templates yet.')),
      sup ? versionsCard() : null,
      h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, 'This device'), h('span', { class: 'note' }, 'How the back office looks and what it remembers on this phone or computer. Nothing in the Sheet changes.')),
        h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: function () {
          store.set(TKEY, null); document.documentElement.removeAttribute('data-theme'); S.f = {}; S.draft = {}; S.preview = {};
          shell(); render(); toast('This device is back to the defaults: automatic theme, no filters, nothing half typed.');
        } }, 'Reset this device’s view')))
    ];
  }

  /* ---------- Versions: the Super Admin's saved copies and rollback. Sent to, and drawn for, nobody else. ---------- */
  function versionsCard() {
    var list = S.d.versions || [], k = 'ver:note';
    var bSave = h('button', { class: 'btn pri', type: 'button' }, 'Save a version now');
    bSave.addEventListener('click', function () {
      act(bSave, 'verSave', { note: val(k, '') }, { patch: function (res) { S.d.versions = res.versions; clearDraft(k); } });
    });
    return h('div', { class: 'card glass', id: 'versions' }, h('div', { class: 'card-h' }, h('h2', null, 'Versions'),
      h('span', { class: 'note' }, 'Only you see this card. Each version is a copy of every setting and every email template. One is kept automatically before changes (at most one an hour) and before every rollback, so a rollback can be undone.')),
      h('div', { class: 'row', style: 'margin-bottom:12px;align-items:flex-end' }, h('div', { style: 'flex:1;min-width:0' }, field('Note for this version', input(k, '', { placeholder: 'Such as: before the January fee change', maxlength: 200 }))), bSave),
      list.length ? h('div', { class: 'list' }, list.map(function (v) {
        var n = v.settings.length, m = v.templates.length, same = !n && !m;
        var b = h('button', { class: 'btn sm', type: 'button' }, 'Roll back to this');
        b.addEventListener('click', function () {
          ask('Roll back to ' + when(v.saved) + '?', h('div', null,
            h('p', null, 'A copy of how things are now is saved first, so you can come back. Every household’s total and balance is worked out again.'),
            n ? h('ul', { class: 'difflist' }, v.settings.map(function (x) { return h('li', null, h('b', null, CFG_LABELS[x.key] || x.key), ': ' + showVal(x.now) + ' → ' + showVal(x.then)); })) : null,
            m ? h('p', null, m + (m === 1 ? ' template goes' : ' templates go') + ' back to the wording of that day: ' + v.templates.join(', ') + '.') : null,
            v.hasTemplates ? null : h('p', { class: 'note' }, 'This version holds settings only.')), 'Roll back').then(function (ok) {
            if (ok) act(b, 'verRestore', { id: v.id }, { patch: function (res) {
              Object.keys(res.values || {}).forEach(function (key) { setCfg(key, res.values[key]); });
              if (res.templates) S.d.templates = res.templates;
              S.d.versions = res.versions;
            } });
          });
        });
        return h('div', { class: 'item' }, h('div', { class: 'item-h' }, h('b', null, when(v.saved)),
          h('span', { class: 'right' }, pill(v.kind || 'Saved', v.kind === 'Baseline' ? 'ok' : v.kind === 'Automatic' ? '' : 'plain'), same ? pill('same as now', 'ok') : pill('differs', 'warn'))),
          h('div', { class: 'meta' }, h('span', null, v.note || '(no note)'), h('span', { class: 'faint' }, (v.by ? 'by ' + v.by + ' · ' : '') + v.id)),
          same ? null : h('div', { class: 'meta' }, h('span', null, [n ? plural(n, 'setting') : '', m ? plural(m, 'template') : ''].filter(Boolean).join(' and ') + ' differ from now' +
            (n ? ': ' + v.settings.map(function (x) { return (CFG_LABELS[x.key] || x.key) + ' was ' + showVal(x.then); }).join('; ') : ''))),
          same ? null : h('div', { class: 'row end', style: 'margin-top:8px' }, b));
      })) : empty('No versions yet. One is saved the next time the backend sets itself up.'),
      h('p', { class: 'note', style: 'margin-top:10px' }, 'Kept on the Versions tab of the Sheet. Saved and Baseline versions are never deleted; the oldest automatic ones make room after 60. The family code and the other Sheet-only settings are not in a version.'));
  }

  /* ---------- History: who changed what ---------- */
  var HIST_KINDS = [['changes', 'Changes'], ['settings', 'Settings and defaults'], ['people', 'Who can sign in'], ['payments', 'Payments'], ['households', 'Households'], ['emails', 'Emails'], ['money', 'Money'], ['content', 'Site data'], ['signin', 'Sign-ins'], ['all', 'Everything']];
  function auditKind(a) {
    var x = low(a.Action);
    if (/^signed in/.test(x)) return 'signin';
    if (/setting|default|template reset|rolled back|version/.test(x)) return 'settings';
    if (/admin|access|back office link/.test(x)) return 'people';
    if (/payment|receipt/.test(x)) return 'payments';
    if (/household|attendee|private link|registration/.test(x)) return 'households';
    if (/^(agenda item|branch|name|person|tree note|post) /.test(x)) return 'content';
    if (/email|update|template|contact|draft|mail|queue/.test(x)) return 'emails';
    if (/expense|transfer|holder|budget/.test(x)) return 'money';
    return 'other';
  }
  function viewHistory() {
    var all = S.d.audit || [], kind = S.f.hKind || 'changes', who = S.f.hWho || '', q = low(S.f.hSearch);
    var people = []; all.forEach(function (a) { var w = whoShort(a.Who); if (a.Who && people.indexOf(w) < 0) people.push(w); });
    people.sort(function (a, b) { return a.localeCompare(b); });
    var rows = all.filter(function (a) {
      var k = auditKind(a);
      if (kind === 'changes' ? k === 'signin' : kind !== 'all' && k !== kind) return false;
      if (who && whoShort(a.Who) !== who) return false;
      return !q || [a.Who, a.Action, a.Target, a.Detail].join(' ').toLowerCase().indexOf(q) >= 0;
    });
    var shown = rows.slice(0, S.f.hMore ? rows.length : 100);
    return [
      header('History', 'Every change made in the back office, and every sign-in: who, when and what. Changes typed straight into the Config, Admins and Defaults tabs of the Sheet are listed too.'),
      h('div', { class: 'card glass' },
        h('div', { class: 'row', style: 'margin-bottom:10px;gap:10px' }, searchBox('hSearch', 'Search the history'),
          h('select', { class: 'in', style: 'max-width:220px', 'aria-label': 'Person', onchange: function (e) { S.f.hWho = e.target.value; render(); } }, h('option', { value: '' }, 'Everyone'), people.map(function (p) { return h('option', { value: p, selected: p === who }, p); }))),
        h('div', { style: 'margin-bottom:12px' }, chips('hKind', HIST_KINDS, 'changes')),
        shown.length ? h('div', { class: 'tw' }, h('table', { class: 't cards' }, h('thead', null, h('tr', null, ['When', 'Who', 'What', 'Detail'].map(function (x) { return h('th', null, x); }))),
          h('tbody', null, shown.map(function (a) {
            return h('tr', null, td('When', when(a.When), 'first'), td('Who', [whoShort(a.Who), a.Level ? h('span', { class: 'sub' }, a.Level) : null]),
              td('What', [a.Action, a.Target ? h('span', { class: 'sub' }, a.Target) : null]), td('Detail', h('span', { class: 'pre' }, str(a.Detail))));
          })))) : empty(all.length ? 'Nothing matches.' : 'No changes made in the back office yet.'),
        h('div', { class: 'row', style: 'margin-top:12px' },
          h('span', { class: 'note' }, 'Showing ' + shown.length + ' of ' + rows.length + (S.d.auditTotal > all.length ? '. The newest ' + all.length + ' of ' + S.d.auditTotal + ' lines are loaded; the Audit tab in the Sheet has them all.' : '.')),
          h('span', { class: 'spacer' }), rows.length > shown.length ? h('button', { class: 'btn sm', type: 'button', onclick: function () { S.f.hMore = true; render(); } }, 'Show all ' + rows.length) : null))
    ];
  }
  function copy(text) {
    (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () { toast('Copied.'); }, function () { toast('Select the link and copy it.', true); });
  }
  function cfgField(key, label, value) {
    var k = 'cfg:' + key, yn = CFG_YN.indexOf(key) >= 0, dateK = /deadline|Payment$/.test(key);
    var el = yn ? select(k, yes(value) ? 'Yes' : 'No', ['Yes', 'No']) : input(k, str(value), { type: dateK ? 'date' : key === 'treasurerEmail' ? 'email' : 'text', inputmode: /^fee/.test(key) ? 'decimal' : null });
    var b = h('button', { class: 'btn sm', type: 'button' }, 'Save');
    b.addEventListener('click', function () {
      var v = val(k, yn ? (yes(value) ? 'Yes' : 'No') : str(value));
      var doIt = function () { act(b, 'cfgSet', { key: key, value: v }, { patch: function (res) { setCfg(key, res.value); }, ok: label + ' saved.' }); };
      if (key === 'siteLive' || key === 'openRegistration' || /^fee/.test(key)) ask('Change ' + label + '?', key === 'siteLive' ? 'This changes what every new registration email says.' : key === 'openRegistration' ? (v === 'Yes' ? 'Anyone with the website address will be able to register. The family pages still need the family code.' : 'Registering will need the family code again. Family links and QR codes keep working.') : 'Every household’s total and balance is worked out again.', 'Change').then(function (ok) { if (ok) doIt(); }); else doIt();
    });
    var d = cfgDefault(key), diff = cfgChanged(key), last = S.d.cfgLast && S.d.cfgLast[key];
    var bR = h('button', { class: 'btn sm ghost', type: 'button', title: 'Back to the default: ' + (d ? showVal(d.value) : '') }, 'Reset');
    bR.addEventListener('click', function () { resetCfg(bR, key); });
    var note = d ? (diff ? 'Changed. Default: ' + showVal(d.value) + (last ? '. Last changed by ' + whoShort(last.who) + ', ' + when(last.when) : '') : 'This is the default.') : null;
    return h('div', { class: 'cfgf' + (diff ? ' diff' : '') },
      h('div', { class: 'row', style: 'align-items:flex-end' }, h('div', { style: 'flex:1;min-width:0' }, field(label, el)), isAdmin() ? b : null, diff && isAdmin() ? bR : null),
      note ? h('div', { class: 'note dline' }, note) : null);
  }
  function adminsCard() {
    var editing = S.f.adEdit, link = S.d.adminLink || location.origin + location.pathname;
    return h('div', { class: 'card glass', style: 'margin-top:16px' }, h('div', { class: 'card-h' }, h('h2', null, 'Who can sign in'), h('span', { class: 'note' }, (isSuper() ? 'Super Admin: you. Only you see that level, the defaults’ controls and Versions. ' : '') + 'Admin: can change things and add people. Viewer: can look, cannot change. Untick Active to take access away at once.'),
      h('div', { class: 'acts' }, h('button', { class: 'btn sm pri', type: 'button', onclick: function () { S.f.adEdit = 'new'; render(); } }, '+ Add person'))),
      h('div', { class: 'row', style: 'margin-bottom:12px' }, h('div', { class: 'linkbox', style: 'flex:1' }, link), h('button', { class: 'btn', type: 'button', onclick: function () { copy(link); } }, 'Copy link'), h('a', { class: 'btn ghost', href: 'guide.html', target: '_blank', rel: 'noopener' }, 'Guide')),
      h('p', { class: 'note', style: 'margin:0 0 12px' }, 'Share this link with a committee member who needs the back office. It opens only for people on this list, so add them first. Ticking “Email them the link” sends it for you.'),
      editing ? adminForm(editing === 'new' ? null : S.d.admins.filter(function (a) { return a._row === editing; })[0]) : null,
      h('div', { class: 'tw' }, h('table', { class: 't cards' }, h('thead', null, h('tr', null, ['Name', 'Email', 'Level', 'Active', 'Last sign-in', ''].map(function (x) { return h('th', null, x); }))),
        h('tbody', null, S.d.admins.map(function (a) {
          var lv = adminLevel(a), locked = !isSuper() && (lv === SUPER || a._owner);
          if (locked) lv = 'Admin';
          return h('tr', null, td('Name', a.Name, 'first'), td('Email', a.Email), td('Level', lv === SUPER ? pill(SUPER, 'plain') : lv), td('Active', yes(a.Active) ? pill('active', 'ok') : pill('off', '')),
            td('Last sign-in', a['Last login'] ? when(a['Last login']) : '—'),
            td('', locked ? h('span', { class: 'faint', title: 'The site owner’s access is changed in the Sheet' }, 'site owner') : h('button', { class: 'btn sm', type: 'button', onclick: function () { S.f.adEdit = a._row; render(); } }, 'Edit')));
        })))));
  }
  function adminLevel(a) { var k = low(a.Level).replace(/[^a-z]/g, ''); return k === 'superadmin' ? SUPER : k === 'admin' ? 'Admin' : 'Viewer'; }
  function adminForm(a) {
    var k = 'ad:' + (a ? a._row : 'new') + ':', b = h('button', { class: 'btn pri', type: 'button' }, 'Save'), lv0 = a ? adminLevel(a) : 'Viewer';
    b.addEventListener('click', function () {
      var x = { Name: val(k + 'Name', a ? a.Name : ''), Email: val(k + 'Email', a ? a.Email : ''), Level: val(k + 'Level', lv0), Active: val(k + 'Active', a ? yes(a.Active) : true), Notes: val(k + 'Notes', a ? str(a.Notes) : '') };
      if (a) { x._row = a._row; x.match = { Email: a.Email }; }
      var send = function () { act(b, 'adminSave', { admin: x, invite: !!val(k + 'invite', !a) }, { patch: function (res) { upsert(S.d.admins, res.admin); clearDraft(k); S.f.adEdit = null; }, ok: 'Saved.' }); };
      if (x.Level === SUPER && lv0 !== SUPER) ask('Make ' + (x.Name || 'this person') + ' a Super Admin?', 'A Super Admin can change the defaults, and add, change or switch off any Admin or Super Admin, you included.', 'Make Super Admin').then(function (ok) { if (ok) send(); });
      else send();
    });
    return h('div', { style: 'margin:6px 0 16px;padding:14px;border:1px solid var(--line);border-radius:var(--radius-sm)' }, h('div', { class: 'form' },
      field('Name', input(k + 'Name', a ? a.Name : '')), field('Email', input(k + 'Email', a ? a.Email : '', { type: 'email' })),
      field('Level', select(k + 'Level', lv0, S.d.lists.levels)), field('Notes', input(k + 'Notes', a ? str(a.Notes) : ''))),
      h('div', { class: 'row', style: 'margin-top:12px' }, check(k + 'Active', a ? yes(a.Active) : true, 'Active'), check(k + 'invite', !a, a ? 'Email them the link again' : 'Email them the link'), h('span', { class: 'spacer' }),
        h('button', { class: 'btn ghost', type: 'button', onclick: function () { S.f.adEdit = null; clearDraft(k); render(); } }, 'Cancel'), b));
  }
  function postsCard() {
    var list = S.d.entries;
    return h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, 'Posts on the site'), h('span', { class: 'note' }, 'Stories, tributes, veterans, the directory, photos and the marketplace. Hide one to take it (and its photo) off the site.'),
        isAdmin() ? h('div', { class: 'acts' }, h('button', { class: 'btn pri sm', type: 'button', onclick: function () { S.f.postAdd = !S.f.postAdd; render(); } }, S.f.postAdd ? 'Close' : '+ Add a post')) : null),
      S.f.postAdd && isAdmin() ? postForm() : null,
      list.length ? h('div', { class: 'list' }, list.slice(0, 100).map(function (e) {
        var vis = yes(e.Visible), b = h('button', { class: 'btn sm' + (vis ? ' badb' : ' okb'), type: 'button' }, vis ? 'Hide' : 'Show');
        b.addEventListener('click', function () { act(b, 'entryVisible', { entryId: e['Entry ID'], visible: !vis }, { patch: function (res) { upsert(S.d.entries, res.entry); } }); });
        return h('div', { class: 'item' }, h('div', { class: 'item-h' }, pill(e.Type, 'plain'), h('b', null, str(e.Title) || '(untitled)'), h('span', { class: 'faint' }, [e['Posted by'], day(e.Posted)].filter(Boolean).join(' · ')),
          h('span', { class: 'right' }, vis ? pill('shown', 'ok') : pill('hidden', ''), isAdmin() ? b : null)), e.Body ? h('div', { class: 'meta pre' }, str(e.Body).slice(0, 240)) : null);
      })) : empty('No posts yet.'));
  }

  /* ---------- Site data (Agenda, Branches, Names, the family tree, Tree notes, Posts) ----------
     The tabs the website reads that have no screen of their own. The column list for each comes from the backend
     (lists.dataTabs, DATA_TABS in Code.gs), so a column added there shows up here. Every add, change and removal is in History. */
  var DATA_ORDER = ['agenda', 'branches', 'names', 'people', 'treeNotes', 'posts'];
  var DATA_HELP = {
    agenda: 'The schedule on the Reunion page. Rows with the same Day and Date make one day, in the order they are listed here.',
    branches: 'The branch list on the Register form and the family page. One row per child of the founders; Line groups them.',
    names: 'Names on the family page, with a note and the question to ask relatives.',
    people: 'The family tree. Parents and Partners hold IDs from this list. Leave ID blank and the next one (p1, p2, …) is given.',
    treeNotes: 'Notes shown beside the family tree.',
    posts: ''
  };
  var COL_NOTE = {
    agenda: { Day: 'Such as Friday. Rows with the same Day and Date are one day.', Date: 'As it should read, such as July 2', Time: 'Such as 2:00 PM' },
    branches: { Line: 'The founders’ line this branch belongs to', Child: 'The child the branch is named for' },
    people: { ID: 'Blank gives the next one', Born: 'As it should read, such as 1931', Parents: 'IDs, separated by commas', Partners: 'IDs, separated by commas', Order: 'Left to right among brothers and sisters. Blank puts them last.' }
  };
  var DATA_LONG = { Note: 1, Question: 1, Story: 1 };
  function dataSpec(k) { return (S.d.lists.dataTabs || {})[k] || null; }
  function dataRows(k) { return (S.d.data && S.d.data[k]) || []; }
  function dataMatch(spec, row) { var m = {}; spec.cols.forEach(function (c) { m[c] = row[c] == null ? '' : row[c]; }); return m; }
  function personName(id) { var p = dataRows('people').filter(function (x) { return str(x.ID).trim() === id; })[0]; return p ? str(p.Name) : '?'; }
  function idsText(v) { return str(v).split(',').map(function (x) { return x.trim(); }).filter(Boolean).map(function (id) { return id + ' (' + personName(id) + ')'; }).join(', '); }
  function viewData(arg) {
    var cur = DATA_ORDER.indexOf(arg) >= 0 ? arg : 'agenda';
    var nav = h('div', { class: 'chips', role: 'group', 'aria-label': 'Tab', style: 'margin-bottom:14px' }, DATA_ORDER.map(function (k) {
      var spec = dataSpec(k), n = k === 'posts' ? (S.d.entries || []).length : dataRows(k).length;
      return h('a', { class: 'chip', href: '#data/' + k, 'aria-pressed': String(k === cur) }, k === 'posts' ? 'Posts' : spec ? spec.label : k, h('span', { class: 'n' }, String(n)));
    }));
    var head = header('Site data', 'What the website shows, straight from the Sheet: the schedule, branches, names, the family tree and posts. Add, change or remove a row here; History keeps every change.');
    if (cur === 'posts') return [head, nav, postsCard()];
    return [head, nav].concat(dataCard(cur));
  }
  function dataCard(k) {
    var spec = dataSpec(k);
    if (!spec) return h('div', { class: 'card glass' }, empty('This page is out of date. Press Reload.'));
    var rows = dataRows(k), q = low(S.f['dq:' + k]), ed = S.f.dEdit && S.f.dEdit.tab === k ? S.f.dEdit.row : null;
    var shown = rows.filter(function (r) { return !q || spec.cols.map(function (c) { return str(r[c]); }).join(' ').toLowerCase().indexOf(q) >= 0; });
    var cols = spec.cols.filter(function (c) { return k !== 'people' || ['ID', 'Name', 'Born', 'Place', 'Parents', 'Partners'].indexOf(c) >= 0; });
    var editRow = ed && ed !== 'new' ? rows.filter(function (r) { return r._row === ed; })[0] : null;
    return [
      ed && isAdmin() ? dataForm(k, spec, ed === 'new' ? null : editRow) : null,
      h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, spec.label), h('span', { class: 'note' }, DATA_HELP[k] || ''),
        isAdmin() ? h('div', { class: 'acts' }, h('button', { class: 'btn pri sm', type: 'button', onclick: function () { S.f.dEdit = { tab: k, row: 'new' }; render(); window.scrollTo(0, 0); } }, '+ Add')) : null),
        rows.length > 8 ? h('div', { class: 'row', style: 'margin-bottom:10px' }, searchBox('dq:' + k, 'Search ' + spec.label.toLowerCase())) : null,
        shown.length ? h('div', { class: 'tw' }, h('table', { class: 't cards' }, h('thead', null, h('tr', null, cols.concat(['']).map(function (c) { return h('th', null, c); }))),
          h('tbody', null, shown.map(function (r) {
            return h('tr', { class: ed === r._row ? 'sel' : null }, cols.map(function (c, i) {
              var v = c === 'Parents' || c === 'Partners' ? idsText(r[c]) : str(r[c]);
              return td(c, v.length > 140 ? v.slice(0, 140) + '…' : v, i === 0 ? 'first' : null);
            }), td('', isAdmin() ? h('span', { class: 'row', style: 'gap:6px;flex-wrap:nowrap' },
              h('button', { class: 'btn sm', type: 'button', onclick: function () { S.f.dEdit = { tab: k, row: r._row }; render(); window.scrollTo(0, 0); } }, 'Edit'),
              dataRemoveBtn(k, spec, r)) : null));
          })))) : empty(rows.length ? 'Nothing matches.' : 'Nothing on the ' + spec.tab + ' tab yet.' + (isAdmin() ? ' Press + Add.' : '')))
    ];
  }
  function dataRemoveBtn(k, spec, r) {
    var b = h('button', { class: 'btn sm ghost', type: 'button', title: 'Remove', 'aria-label': 'Remove' }, '✕');
    b.addEventListener('click', function () {
      var what = spec.title.map(function (c) { return str(r[c]).trim(); }).filter(Boolean).join(' · ') || 'this row';
      ask('Remove ' + what + '?', 'It comes off the ' + spec.tab + ' tab and the website. History keeps what it said, so it can be typed back.', 'Remove', 'badb').then(function (ok) {
        if (!ok) return;
        act(b, 'dataRemove', { tab: k, item: { _row: r._row, match: dataMatch(spec, r) } }, { ok: 'Removed.', patch: function () {
          S.d.data[k] = dataRows(k).filter(function (x) { return x._row !== r._row; }).map(function (x) { return x._row > r._row ? Object.assign({}, x, { _row: x._row - 1 }) : x; });
          if (S.f.dEdit && S.f.dEdit.tab === k) S.f.dEdit = null;
        } });
      });
    });
    return b;
  }
  function dataForm(k, spec, r) {
    var key = 'd:' + k + ':' + (r ? r._row : 'new') + ':', b = h('button', { class: 'btn pri', type: 'button' }, r ? 'Save changes' : 'Add');
    function close() { S.f.dEdit = null; clearDraft(key); render(); }
    var inputs = {};
    var fields = spec.cols.map(function (c) {
      var init = r ? str(r[c]) : '', el, listId = null;
      if (DATA_LONG[c]) el = area(key + c, init, { rows: c === 'Story' ? 6 : 3 });
      else {
        if ((k === 'agenda' && c === 'Day') || (k === 'branches' && c === 'Line') || (k === 'agenda' && c === 'Where')) listId = 'dl-' + k + '-' + c.toLowerCase();
        el = input(key + c, init, { list: listId, inputmode: c === 'Order' ? 'numeric' : null, placeholder: k === 'people' && c === 'ID' && !r ? 'p' + (dataRows('people').length + 1) : null });
      }
      inputs[c] = el;
      var extra = null;
      if (listId) {
        var seen = []; dataRows(k).forEach(function (x) { var v = str(x[c]).trim(); if (v && seen.indexOf(v) < 0) seen.push(v); });
        extra = h('datalist', { id: listId }, seen.map(function (v) { return h('option', { value: v }); }));
      }
      if (k === 'people' && (c === 'Parents' || c === 'Partners')) {
        var me = r ? str(r.ID).trim() : '';
        extra = h('select', { class: 'in', style: 'margin-top:6px', 'aria-label': 'Add to ' + c, onchange: function (e) {
          var id = e.target.value; if (!id) return;
          var cur = str(el.value).split(',').map(function (x) { return x.trim(); }).filter(Boolean);
          if (cur.indexOf(id) < 0) cur.push(id);
          el.value = cur.join(', '); S.draft[key + c] = el.value; e.target.value = '';
        } }, h('option', { value: '' }, '+ Pick someone…'), dataRows('people').filter(function (x) { return str(x.ID).trim() && str(x.ID).trim() !== me; })
          .map(function (x) { return h('option', { value: str(x.ID).trim() }, str(x.Name) + ' (' + str(x.ID).trim() + ')'); }));
      }
      var note = (COL_NOTE[k] || {})[c];
      return h('label', { class: 'f' + (DATA_LONG[c] ? ' wide' : '') }, h('span', { class: 'l' }, c + (spec.need && spec.need.indexOf(c) >= 0 ? ' *' : '')), el, extra, note ? h('span', { class: 'note' }, note) : null);
    });
    b.addEventListener('click', function () {
      var item = {};
      spec.cols.forEach(function (c) { item[c] = val(key + c, r ? str(r[c]) : ''); });
      if (r) { item._row = r._row; item.match = dataMatch(spec, r); }
      act(b, 'dataSave', { tab: k, item: item }, { ok: r ? 'Saved.' : 'Added.', patch: function (res) {
        if (!S.d.data[k]) S.d.data[k] = [];
        upsert(S.d.data[k], res.item); clearDraft(key); S.f.dEdit = null;
      } });
    });
    return h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, (r ? 'Change: ' : 'Add to ') + spec.label), h('span', { class: 'note' }, 'Goes on the ' + spec.tab + ' tab and the website as soon as it is saved.'),
      h('div', { class: 'acts' }, h('button', { class: 'btn sm ghost', type: 'button', onclick: close }, 'Cancel'))),
      h('div', { class: 'form' }, fields), h('div', { class: 'row end', style: 'margin-top:12px' }, b));
  }
  var POST_TYPES = { story: 'Story', memoriam: 'In memoriam (tribute)', veteran: 'Veteran', directory: 'Directory (family business or service)', market: 'Marketplace' };
  function postForm() {
    var k = 'post:new:', types = (S.d.lists.entryTypes || []).filter(function (t) { return t !== 'photo'; });
    var b = h('button', { class: 'btn pri', type: 'button' }, 'Add the post');
    b.addEventListener('click', function () {
      var e = { Type: val(k + 'Type', types[0]), Title: val(k + 'Title', ''), Subtitle: val(k + 'Subtitle', ''), Meta: val(k + 'Meta', ''), Body: val(k + 'Body', ''),
        Contact: val(k + 'Contact', ''), 'Posted by': val(k + 'by', S.me.name), Visible: val(k + 'Visible', true) };
      act(b, 'entryAdd', { entry: e }, { ok: 'Posted.', patch: function (res) { S.d.entries.unshift(res.entry); clearDraft(k); S.f.postAdd = false; } });
    });
    return h('div', { style: 'margin:6px 0 16px;padding:14px;border:1px solid var(--line);border-radius:var(--radius-sm)' },
      h('div', { class: 'form' },
        field('Kind of post', select(k + 'Type', types[0], types.map(function (t) { return [t, POST_TYPES[t] || t]; }))),
        field('Title', input(k + 'Title', ''), 'The name: of the person, the business or the story'),
        field('Subtitle', input(k + 'Subtitle', ''), 'Such as the years, the branch or the trade'),
        field('Meta', input(k + 'Meta', ''), 'A short line, such as a place or a price'),
        field('Words', area(k + 'Body', '', { rows: 6 }), null, true),
        field('Contact', input(k + 'Contact', ''), 'Phone, email or website, for the directory and marketplace'),
        field('Posted by', input(k + 'by', S.me.name), 'Who it is from, as the family will see it')),
      h('div', { class: 'row', style: 'margin-top:12px' }, check(k + 'Visible', true, 'Show it on the site now'), h('span', { class: 'note' }, 'Photos are added from the website.'), h('span', { class: 'spacer' }), b));
  }

  /* ---------- Households: add one (registered by phone, on paper, in person) ---------- */
  function regAddForm() {
    var k = 'hhnew:', akey = 'hhnew:att';
    var list = S.draft[akey] || (S.draft[akey] = [{ name: '', band: 'a23', age: '', shirt: '', diet: '' }]);
    var fields = [['First', 'First name *'], ['Middle', 'Middle'], ['Last', 'Last name *'], ['Preferred', 'Goes by'], ['Email', 'Email'], ['Phone', 'Phone'], ['City', 'City'], ['State', 'State'],
      ['Branch', 'Branch'], ['Parents', 'Parents'], ['Grandparent', 'Grandparent'], ['Spouse', 'Spouse'], ['Lodging', 'Lodging'], ['Arrive', 'Arrive'], ['Depart', 'Depart']];
    var dayKeys = Object.keys(S.d.lists.days || {});
    var b = h('button', { class: 'btn pri', type: 'button' }, 'Register this household');
    b.addEventListener('click', function () {
      var reg = {};
      fields.forEach(function (f) { reg[f[0]] = val(k + f[0], ''); });
      reg.Needs = val(k + 'Needs', ''); reg['Show on list'] = val(k + 'show', true) ? 'Yes' : 'No'; reg['Mail opt-out'] = val(k + 'optout', false) ? 'Yes' : '';
      var days = dayKeys.filter(function (dk) { return val(k + 'day:' + dk, true); });
      var att = list.filter(function (p) { return str(p.name).trim(); }).map(function (p) { return { name: p.name, band: p.band, age: p.age, shirt: p.shirt, diet: p.diet }; });
      act(b, 'regAdd', { reg: reg, days: days, attendees: att, sendLink: !!str(reg.Email).trim() && val(k + 'send', true) }, { patch: function (res) {
        S.d.regs.push(res.reg); clearDraft(k); S.f.hhAdd = false;
        if (str(res.reg.Branch).trim() && S.d.lists.branches.indexOf(res.reg.Branch) < 0) S.d.lists.branches.push(res.reg.Branch);
      }, after: function (res) { go('#households/' + encodeURIComponent(res.reg['Household ID'])); } });
    });
    var branchOpts = [];
    dataRows('branches').forEach(function (x) { var c = str(x.Child).trim(); if (c && branchOpts.indexOf(c) < 0) branchOpts.push(c); });
    S.d.lists.branches.forEach(function (c) { if (branchOpts.indexOf(c) < 0) branchOpts.push(c); });
    var rows = list.map(function (p, i) {
      function upd(key) { return function (e) { list[i][key] = e.target.value; }; }
      var bandSel = h('select', { class: 'in', 'aria-label': 'Age group', onchange: function (e) { list[i].band = e.target.value; } }, bands().map(function (bd) { return h('option', { value: bd.key, selected: bandKey(p.band, p.age) === bd.key }, bd.label); }));
      return h('div', { class: 'att' },
        h('input', { class: 'in nm', value: p.name, placeholder: 'Name', 'aria-label': 'Name', oninput: upd('name') }), bandSel,
        h('input', { class: 'in', value: p.age, placeholder: 'Age', 'aria-label': 'Age', inputmode: 'numeric', oninput: function (e) { list[i].age = e.target.value; list[i].band = bandKey(list[i].band, list[i].age); bandSel.value = list[i].band; } }),
        h('input', { class: 'in', value: p.shirt, placeholder: 'Shirt', 'aria-label': 'Shirt size', oninput: upd('shirt') }),
        h('input', { class: 'in', value: p.diet, placeholder: 'Diet', 'aria-label': 'Dietary need', oninput: upd('diet') }),
        h('button', { class: 'btn sm ghost', type: 'button', title: 'Remove', 'aria-label': 'Remove ' + (p.name || 'person'), onclick: function () { list.splice(i, 1); render(); } }, '✕'));
    });
    return h('div', { class: 'card glass' }, h('div', { class: 'card-h' }, h('h2', null, 'Add a household'),
      h('span', { class: 'note' }, 'For a family that registers by phone, on paper or in person. It goes on Registrations exactly as if they had used the website, and the balance is worked out.'),
      h('div', { class: 'acts' }, h('button', { class: 'btn sm ghost', type: 'button', onclick: function () { S.f.hhAdd = false; clearDraft(k); render(); } }, 'Cancel'))),
      h('div', { class: 'form' }, fields.map(function (f) {
        var t = f[0] === 'Arrive' || f[0] === 'Depart' ? 'date' : f[0] === 'Email' ? 'email' : f[0] === 'Phone' ? 'tel' : 'text';
        return field(f[1], input(k + f[0], '', { type: t, list: f[0] === 'Branch' ? 'dl-hh-branch' : null }), f[0] === 'Email' ? 'Optional. With none, the household gets no emails.' : null);
      }), h('datalist', { id: 'dl-hh-branch' }, branchOpts.map(function (v) { return h('option', { value: v }); })),
      field('Days', h('div', { class: 'row' }, dayKeys.map(function (dk) { return check(k + 'day:' + dk, true, S.d.lists.days[dk]); })), null, true),
      field('Other needs', area(k + 'Needs', ''), null, true)),
      h('h3', { style: 'margin:16px 0 8px' }, 'Who is coming'),
      h('div', { class: 'att h' }, h('span', null, 'Name'), h('span', null, 'Age group'), h('span', null, 'Age'), h('span', null, 'Shirt'), h('span', null, 'Diet'), h('span')),
      rows, h('button', { class: 'btn sm', type: 'button', onclick: function () { list.push({ name: '', band: 'a23', age: '', shirt: '', diet: '' }); render(); } }, '+ Person'),
      h('p', { class: 'note', style: 'margin-top:6px' }, 'Fees go by age on July 2, 2027. A typed age decides the group.'),
      h('div', { class: 'row', style: 'margin-top:12px;gap:14px' }, check(k + 'show', true, 'Show on the family roll'), check(k + 'send', true, 'Email them the registration (when there is an email)'),
        check(k + 'optout', false, 'No committee emails'), h('span', { class: 'spacer' }), b));
  }

  /* ---------- start ---------- */
  window.addEventListener('hashchange', function () { if (S.d) render(); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && S.d && Date.now() - S.loadedAt > 5 * 60000) load(true); });
  if (!API) app.replaceChildren(h('div', { class: 'cover' }, h('div', { class: 'signin glass' }, h('h1', null, 'Not connected'), h('p', { class: 'lead' }, 'config.js has no apiUrl.'))));
  else if (S.session) start();
  else signInPage();
})();
