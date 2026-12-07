/* Lewis Family Reunion 2027 — site logic. Talks to the Google Apps Script backend set in config.js. */
(() => {
'use strict';
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = n => n == null || n === '' || isNaN(n) ? 'TBA' : '$' + Number(n).toLocaleString('en-US', {minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2});
const store = {
  get(k){ try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v){ try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) {} }
};
const API = (window.LR && window.LR.apiUrl) || '';
const PHOTOS_ENABLED = (window.LR && window.LR.photosEnabled) !== false;
/* Phased rollout: config.js may list the live sections. Anything not listed is hidden (nav link, section, Home tile)
   and its hash falls back to #home. No list means every section is live. Home is always live. */
const SECTIONS = (window.LR && Array.isArray(window.LR.sections)) ? window.LR.sections.map(String) : null;
const live = v => v === 'home' || !SECTIONS || SECTIONS.includes(v);
/* config.js may limit which founding lines the Register branch list offers. No list means every line. */
const REG_LINES = (window.LR && Array.isArray(window.LR.registerLines)) ? window.LR.registerLines.map(String) : null;
/* Optional wording for a few lines this script writes, set by a page before it loads this script (v2/index.html sets it,
   from Vincent's review). Plain text. Without it, the wording below is used. */
const WORDS = window.LR_WORDS || {};
/* Link mode: on a Claude page, which cannot call the backend in the background. Family data is built into the page,
   and the Register button opens the backend's sign-up URL in a new tab, which records the row and confirms it. */
const EMB = (window.LR && window.LR.embedded) || null;
const LINK = (window.LR && window.LR.linkOut) || '';
const LINKMODE = !!EMB;
if (LINKMODE) document.documentElement.classList.add('linkmode');

/* ---------- link parameters: ?c=<family code>&t=<private registration token> ---------- */
(function readLink(){
  const q = new URLSearchParams(location.search);
  const c = q.get('c') || q.get('code');   // ?code= is accepted as an alias of ?c=
  if (c && c.trim()) store.set('lr-code', c.trim());
  if (q.get('t')) store.set('lr-token', q.get('t').trim());
  if (q.has('c') || q.has('code') || q.has('t')) history.replaceState(null, '', location.pathname + location.hash);
})();

/* ---------- look + mode ---------- */
const root = document.documentElement;
function setLook(l){ root.dataset.look = l; $$('.looks button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.l === l))); store.set('lr-look', l); drawRings(true); dispatchEvent(new CustomEvent('lr-look', { detail: l })); }
window.LRSetLook = setLook;
/* Auto is the default: the page follows the phone or computer (light, or Forest when it is set to dark) and changes with it.
   Light, Forest and Espresso are a visitor's own choice and stay put. The small script in the page's <head> sets the same
   thing before the first paint, so keep the two in step. */
const LOOKS = ['sequoia', 'harvest', 'lake'], MODES = ['auto', 'light', 'forest', 'espresso'];
const sysDark = matchMedia('(prefers-color-scheme: dark)');
let modeNow = 'auto';
function setMode(m, save){
  if (m === 'dark') m = 'forest';
  if (m === 'walnut') m = 'espresso';
  if (!MODES.includes(m)) m = 'auto';
  modeNow = m;
  const shown = m === 'auto' ? (sysDark.matches ? 'forest' : 'light') : m;
  root.dataset.mode = shown === 'light' ? 'light' : 'dark';
  root.dataset.ground = shown === 'espresso' ? 'espresso' : 'forest';
  $$('.modes button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.m === m)));
  if (save) store.set('lr-theme', m === 'auto' ? null : m);
  drawRings(true);
}
const sysChanged = () => { if (modeNow === 'auto') setMode('auto'); };
if (sysDark.addEventListener) sysDark.addEventListener('change', sysChanged); else if (sysDark.addListener) sysDark.addListener(sysChanged);
$$('.looks button').forEach(b => b.addEventListener('click', () => setLook(b.dataset.l)));
$$('.modes button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.m, true)));

/* ---------- tree-ring canvas ---------- */
const cv = $('#rings'), ctx = cv && cv.getContext('2d');
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const t0 = performance.now();
let currentView = 'home';
function drawRings(once){
  if (!ctx) return;
  const dpr = Math.min(devicePixelRatio || 1, 2), S = 720;
  if (cv.width !== S * dpr){ cv.width = S * dpr; cv.height = S * dpr; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, S, S);
  ctx.strokeStyle = getComputedStyle(root).getPropertyValue('--accent').trim();
  const t = (performance.now() - t0) / 1000;
  for (let i = 0; i < 22; i++){
    const r = 30 + i * 15;
    ctx.globalAlpha = 0.05 + (i % 4 === 0 ? 0.13 : 0.05);
    ctx.lineWidth = i % 4 === 0 ? 1.4 : 0.8;
    ctx.beginPath();
    for (let a = 0; a <= 360; a += 3){
      const th = a * Math.PI / 180;
      const wob = Math.sin(th * 3 + i * 0.7 + t * 0.15) * (2 + i * 0.25) + Math.sin(th * 5 - i * 0.4 - t * 0.1) * (1 + i * 0.12);
      const x = S / 2 + Math.cos(th) * (r + wob), y = S / 2 + Math.sin(th) * (r + wob) * 0.96;
      a === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.closePath(); ctx.stroke();
  }
  ctx.globalAlpha = 1;
  if (!once && !reduce && !document.hidden && currentView === 'home') requestAnimationFrame(() => drawRings(false));
}

/* ---------- state ---------- */
const DEFAULT_AGENDA = { days: [
  { title: 'Friday', date: 'July 2', items: [ {time:'Afternoon', what:'Hotel check-in', where:'Home2 Suites Fresno Northwest\nor the place you selected'}, {time:'Afternoon through Evening', what:'Meet & Greet', where:"Uncle Clo and Aunt Dot's Place"}, {time:'', what:'Pickup Swag Bag - Mingle', where:''} ] },
  { title: 'Saturday', date: 'July 3', items: [ {time:'Daytime', what:'Reunion activities', where:'Dante Club'}, {time:'Afternoon', what:'Family photo, every branch', where:''}, {time:'Evening', what:'Semi-Formal Banquet', where:'Dante Club'} ] },
  { title: 'Sunday', date: 'July 4', items: [ {time:'Daytime', what:'Prayer sessions and picnic', where:'Frasier Gardens'}, {time:'Afternoon', what:'Group gathering / Reunion Activities', where:''}, {time:'Night', what:'Fourth of July fireworks', where:''} ] },
  { title: 'Monday', date: 'July 5', items: [ {time:'Morning', what:'Farewell breakfast', where:"Tessy's house"}, {time:'', what:'Safe travels home', where:''} ] }
]};
const DAYS = [
  { key: 'fri', label: 'Fri, July 2', long: 'Check-in and Meet & Greet' },
  { key: 'sat', label: 'Sat, July 3', long: 'Reunion day and Banquet' },
  { key: 'sun', label: 'Sun, July 4', long: 'Family day and fireworks' },
  { key: 'mon', label: 'Mon, July 5', long: 'Farewell breakfast' }
];
const S = {
  info: { agenda: DEFAULT_AGENDA, fees: null, deadline: '', roomBlock: '' },
  family: null,            // branches, names, roll, entries, pay — only with the family code
  code: LINKMODE ? String(window.LR.code || '') : (store.get('lr-code') || ''), token: LINKMODE ? '' : (store.get('lr-token') || ''),
  mine: null, codeBad: false, tokenBad: false,   // tokenBad: a registration code the cousin just typed was refused by the server
  tokenTyped: false,                             // true while openByCodes is checking a typed code; a stale stored token is dropped quietly
  treeData: null
};

/* ---------- API ---------- */
/* The family code always travels in the POST body, never in a URL. opt.timeout (ms) gives up on very slow connections. */
/* Every call gives up after API_WAIT, so a button never says "Saving…" for ever on a dead signal. Photo posts pass a longer wait. */
const API_WAIT = 45000;
async function api(action, payload, opt){
  if (!API) throw Object.assign(new Error('The site is not connected to its spreadsheet yet.'), { code: 'noapi' });
  const ms = (opt && opt.timeout) || API_WAIT, ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), ms) : 0;
  try {
    let res;
    try { res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action, code: S.code, ...payload }), signal: ctl ? ctl.signal : undefined }); }
    catch (e) { throw Object.assign(new Error('network'), { code: ctl && ctl.signal.aborted ? 'timeout' : 'network' }); }
    if (!res.ok) throw new Error('The server answered ' + res.status + '.');
    let data;
    try { data = await res.json(); }
    catch (e) { throw Object.assign(new Error('bad answer'), { code: ctl && ctl.signal.aborted ? 'timeout' : 'network' }); }
    if (data && data.error === 'code' && S.code){ S.codeBad = true; renderGates(); }   // no code sent: nothing was typed wrong
    return data;
  } finally { clearTimeout(timer); }
}
const failText = e => (e && e.code === 'noapi') ? e.message
  : (e && e.code === 'timeout') ? 'This is taking too long, which usually means a weak signal. Please try again when you have a better connection.'
  : 'We could not reach the reunion server. Check your connection and try again.';
/* What "too slow" means depends on what was being sent: a story can be sent again safely, a payment report cannot. */
const POST_SLOW = 'This is taking too long, which usually means a weak signal. Your post may still arrive. Press the button again when you have a better connection. It will not post twice.';
const REG_SLOW = 'This is taking too long, which usually means a weak signal. Wait a moment and press the button again. If your registration already reached us, we will say so, and your private link will be in your email.';
const PAY_SLOW = 'This is taking too long, which usually means a weak signal. Before you report it again, reload this page: if the payment is in the list, it reached us.';

/* ---------- routing ---------- */
const VIEWS = ['home','reunion','register','family','photos','market','me'];
function route(){
  let v = location.hash.replace('#', '');
  if (!VIEWS.includes(v) || !live(v)){
    if (v && VIEWS.includes(v)) history.replaceState(null, '', location.pathname + '#home');
    v = 'home';
  }
  currentView = v;
  $$('[data-view]').forEach(s => s.classList.toggle('on', s.dataset.view === v));
  $$('.nav a').forEach(a => { if (a.getAttribute('href') === '#' + v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  window.scrollTo(0, 0);
  if (v === 'home') drawRings(false);
  if (v === 'family' && window.LRTree) LRTree.refit();
}
addEventListener('hashchange', route);
/* Hide everything that belongs to a section that is not live. Nothing is removed, so turning a tab back on is a config.js edit. */
function applySections(){
  VIEWS.filter(v => !live(v)).forEach(v => {
    $$('.nav a[href="#' + v + '"], .tile[href="#' + v + '"], [data-view="' + v + '"]').forEach(el => { el.hidden = true; el.style.display = 'none'; el.setAttribute('aria-hidden', 'true'); });
  });
  /* The Home tiles are a way around the whole site. With one tab left to point at, the essentials above already do that job. */
  const tiles = $('#homeTiles');
  if (tiles) tiles.hidden = $$('#homeTiles .tile').filter(t => !t.hidden).length < 2;
}
$$('.subnav button').forEach(b => b.addEventListener('click', () => {
  $$('.subnav button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  $$('[data-subview]').forEach(d => d.hidden = d.dataset.subview !== b.dataset.sub);
  if (b.dataset.sub === 'tree' && window.LRTree) LRTree.refit();
}));

/* ---------- family-code gate ---------- */
const hasFamily = () => !!S.family;
/* Open registration (Config openRegistration, sent with the public info): the Register form needs no family code. The other
   gates stay. A family link or QR code still brings its code in, and that still opens the family pages. */
const regOpen = () => hasFamily() || !!(S.info && S.info.openRegistration);
/* Who to ask for the family code. The committee address comes with the public info, so it may arrive a moment after the gate is drawn. */
function gateContact(){
  const e = S.info && S.info.email;
  return 'Do not have the code? Ask the relative who told you about the reunion' + (e ? `, or email the committee at <a href="mailto:${esc(e)}">${esc(e)}</a>.` : '.');
}
function fillGateContact(){ $$('[data-gate-contact]').forEach(el => { el.innerHTML = gateContact(); }); }
function renderGates(){
  const show = !hasFamily();
  $$('[data-gate]').forEach((g, i) => {
    const gated = show && !(regOpen() && g.closest('[data-view="register"]'));
    g.hidden = !gated;
    if (!gated) return;
    if (S.loadingFamily){ g.innerHTML = `<h3>Opening the family pages…</h3><p class="hint">One moment while we check your family code.</p>`; return; }
    /* The code is on this device but the server did not answer: say that, rather than asking for a code they already have. */
    if (S.code && S.familyErr && !S.codeBad){
      g.innerHTML = `<h3>We could not reach the reunion server</h3><p>Your family code is saved on this device, so there is nothing to type. Check your connection, then try again.</p>
        <div class="row"><button type="button" class="btn" data-gate-retry>Try again</button></div>`;
      return;
    }
    g.innerHTML = `<h3>Family members only</h3><p>${S.codeBad ? 'That family code did not work. ' : ''}${esc(WORDS.gateText || 'This part of the site is for Lewis family. Open the link the reunion committee sent you, or enter the family code from it.')}</p>
      <div class="row"><input type="text" id="gate-in-${i}" placeholder="Family code" autocomplete="off" autocapitalize="none" spellcheck="false" aria-label="Family code" style="flex:1;min-width:200px;max-width:340px"><button type="button" class="btn" data-gate-go="${i}">Continue</button></div>
      <div class="msg err" data-gate-msg role="alert"></div>
      <p class="hint" style="margin:4px 0 0" data-gate-contact>${gateContact()}</p>
      <p class="hint" style="margin:8px 0 0">Have a registration code too? Enter it on <a href="#me">My Registration</a>.</p>`;
  });
  $('#regForm').hidden = !regOpen();
  $('.subnav').hidden = show;
  $$('[data-subview]').forEach(d => { if (show) d.hidden = true; });
  if (!show){ const on = $('.subnav [aria-pressed="true"]'); $$('[data-subview]').forEach(d => d.hidden = d.dataset.subview !== (on ? on.dataset.sub : 'tree')); }
  $$('.adder').forEach(a => a.hidden = show);
  renderPhotosGate(); renderMeEntry();
}
document.addEventListener('click', e => {
  if (e.target.closest('[data-gate-retry]')){ S.familyTries = 0; loadFamily(); return; }
  const b = e.target.closest('[data-gate-go]'); if (!b) return;
  const input = $('#gate-in-' + b.dataset.gateGo), v = input.value.trim();
  if (!v){ const m = b.closest('[data-gate]').querySelector('[data-gate-msg]'); if (m) m.textContent = 'Type the family code first.'; input.focus(); return; }
  S.code = v; S.codeBad = false; store.set('lr-code', v); loadFamily();
});
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id && e.target.id.startsWith('gate-in-')){ e.preventDefault(); $(`[data-gate-go="${e.target.id.slice(8)}"]`).click(); } });

/* ---------- public info ---------- */
function fmtDate(iso){ if (!iso) return ''; const d = new Date(iso + 'T12:00:00'); return isNaN(d) ? iso : d.toLocaleDateString('en-US', {month: 'long', day: 'numeric', year: 'numeric'}); }
function renderAgenda(){
  const days = (S.info.agenda && S.info.agenda.days && S.info.agenda.days.length) ? S.info.agenda.days : DEFAULT_AGENDA.days;
  $('#agenda').innerHTML = days.map(d => `<div class="card day"><div class="d">${esc(d.date)}</div><h3>${esc(d.title)}</h3><div style="margin-top:10px">${(d.items || []).map(it => `<div class="item"><div class="t">${esc(it.time || 'Time TBA')}</div><div class="w">${esc(it.what)}</div>${it.where ? `<div class="p">${esc(it.where).replace(/\n/g, '<br>')}</div>` : ''}</div>`).join('')}</div></div>`).join('');
}
/* Fees by age at the reunion (July 2, 2027). The same bands are in Code.gs (FEE_BANDS); the amounts come from the backend.
   'legacy' is what an older backend understands, so a registration still saves while the two are being updated. */
const FEE_BANDS = [
  { key: 'a23', label: '23 and older', short: '23+', pick: '23 & up', min: 23, legacy: 'adult' },
  { key: 'y16', label: '16 to 22', short: '16–22', pick: '16–22', min: 16, legacy: 'adult' },
  { key: 'c4', label: '4 to 15', short: '4–15', pick: '4–15', min: 4, legacy: 'child' },
  { key: 'i0', label: '3 and under', short: '0–3', pick: '0–3', min: 0, legacy: 'child' }
];
/** A band key from a band key or short label, else from the age, else from the old adult/child word. */
function bandOf(band, age){
  const b = String(band || '').trim(), hit = FEE_BANDS.find(x => x.key === b || x.short === b);
  if (hit) return hit.key;
  const n = parseInt(age, 10);
  if (!isNaN(n) && n >= 0 && n < 130) return FEE_BANDS.find(x => n >= x.min).key;
  return /child/i.test(b) ? 'c4' : 'a23';
}
const adultBand = k => k === 'a23' || k === 'y16';
function feeOf(key){ const f = (S.info.fees || []).find(x => x.key === key); return f && f.fee != null && f.fee !== '' ? Number(f.fee) : null; }
function feeSet(){ return Array.isArray(S.info.fees) && FEE_BANDS.every(b => feeOf(b.key) != null); }
/** The fee list in the registration summary: one row per age group, then the due date. */
function feeListHtml(deadline){
  const ages = { a23: 'Ages 23 and older', y16: 'Ages 16 to 22', c4: 'Ages 4 to 15', i0: 'Ages 3 and under' };
  return '<div class="fees-h">Fees per person, by age on July 2, 2027</div>' +
    FEE_BANDS.map(b => `<div class="feerow"><span>${ages[b.key]}</span><span class="num">${feeOf(b.key) ? money(feeOf(b.key)) : 'Free'}</span></div>`).join('') +
    (deadline ? `<div class="fees-due">Due by ${esc(fmtDate(deadline))}</div>` : '');
}
function renderInfo(){
  const i = S.info;
  $('#roomBlock').textContent = i.roomBlock || 'Room-block details coming from the committee.';
  const NO_FEES = 'The committee will post registration fees soon. You can register now and pay later.';
  /* The Home pieces (#homeFees, #homePay, the counter boxes) are optional: a page without them, such as the link-mode page, still works. */
  const homeFees = $('#homeFees'), homePay = $('#homePay');
  if (feeSet()){ $('#sFeeNote').innerHTML = feeListHtml(i.deadline); if (homeFees) homeFees.innerHTML = feeListHtml(i.deadline) + '<div class="fees-due">Register now and pay later.</div>'; }
  else { $('#sFeeNote').textContent = NO_FEES; if (homeFees) homeFees.textContent = NO_FEES; }
  const faqFees = $('#faqFees');
  if (faqFees){ if (feeSet()) faqFees.innerHTML = feeListHtml(i.deadline) + '<div class="fees-due">' + esc(WORDS.faqFeesDue || 'You can register now and pay later.') + '</div>'; else faqFees.textContent = NO_FEES; }
  const p = (S.family && S.family.pay) || {};
  const ways = [p.zelle && 'Zelle: ' + p.zelle, p.cashapp && 'Cash App: ' + p.cashapp, p.venmo && 'Venmo: ' + p.venmo, p.paypal && 'PayPal: ' + p.paypal].filter(Boolean);
  /* Home, step 2: name the ways to pay once the family code has loaded them. The handles themselves stay on My Registration. */
  const names = [p.zelle && 'Zelle', p.cashapp && 'Cash App', p.venmo && 'Venmo', p.paypal && 'PayPal'].filter(Boolean);
  if (homePay) homePay.textContent = 'Send your fees ' + (names.length ? 'by ' + names.join(names.length > 2 ? ', ' : ' or ') : 'to the committee') + ', then report the payment on My Registration. The committee confirms it and emails you a receipt.';
  const how = (ways.length ? 'Send payment by ' + ways.join(' · ') + '.' : 'The committee will post where to send payment.') + (WORDS.payHowMore ? ' ' + WORDS.payHowMore : '');
  $('#payHow').textContent = how + (p.verifier ? ' ' + p.verifier + ' confirms each payment.' : '') + (i.deadline ? ' Due by ' + fmtDate(i.deadline) + '.' : '');
  $('#faqPay').textContent = WORDS.faqPay || 'Pay the committee using the method posted on your My Registration page. Then report the payment there. Your balance updates once ' + (p.verifier || "the committee's payment verifier") + ' confirms the money arrived. Until then it shows as “awaiting confirmation.”';
  renderAgenda(); updateSummary(); renderCounts();
}
function renderCounts(){
  $('#cdDays').textContent = Math.max(0, Math.ceil((new Date('2027-07-02T12:00:00-07:00') - new Date()) / 864e5));
  /* The two family counters only show once there is something to count: a row of zeros on opening day reads as "nobody is coming". */
  const roll = S.family ? S.family.roll : null;
  const houses = roll ? roll.length : 0;
  const branches = roll ? new Set(roll.map(r => r.branch).filter(b => b && b !== 'Not sure yet' && b !== 'Married into the family')).size : 0;
  const put = (id, n, one, many) => {
    const num = $('#' + id), label = $('#' + id + 'Label'), box = $('#' + id + 'Box');
    if (num) num.textContent = box ? n : (roll ? n : '—');
    if (label) label.textContent = n === 1 ? one : many;
    if (box) box.hidden = !n;
  };
  put('cdHouses', houses, 'household on the list', 'households on the list');
  put('cdBranches', branches, 'branch represented', 'branches represented');
}

/* ---------- family data ---------- */
function linesFrom(branches){
  const by = {};
  branches.forEach(b => { (by[b.line] = by[b.line] || { line: b.line, founders: b.founders, kids: [] }).kids.push(b.child); });
  return Object.values(by);
}
/* The Register branch list: from the family data, or from the public info when registration is open without the code. */
function renderBranches(){
  const src = (S.family && S.family.branches && S.family.branches.length) ? S.family.branches : ((S.info && S.info.branches) || []);
  const sel = $('#fBranch'), cur = sel.value;
  if (!src.length && !regOpen()) return;
  const L = linesFrom(src);
  const offered = REG_LINES ? L.filter(x => REG_LINES.includes(x.line)) : L;   // the Register list; the Our Family cards show every line
  sel.innerHTML = '<option value="">Choose your branch</option>' + offered.map(x => `<optgroup label="${esc(x.line)} line: children of ${esc(x.founders)}">${x.kids.map(k => `<option value="${esc(x.line + ': ' + k)}">${esc(k)}</option>`).join('')}</optgroup>`).join('') +
    '<optgroup label="Other">' + (offered.length > 1 ? '<option value="Both lines">Both lines</option>' : '') + '<option value="Married into the family">Married into the family</option><option value="Not sure yet">Not sure yet</option></optgroup>';
  if (cur) sel.value = cur; else if (S.mine) sel.value = S.mine.reg.branch || '';
}
function renderFamily(){
  const F = S.family;
  if (!F){ renderBranches(); $('#lines').innerHTML = ''; $('#names').innerHTML = ''; $('#meet').hidden = true; $('#roll').innerHTML = ''; ['stories','memoriam','veterans','directory','photos','market'].forEach(n => $('#list-' + n).innerHTML = ''); renderStrip([]); renderCounts(); return; }
  const L = linesFrom(F.branches || []);
  renderBranches();
  $('#lines').innerHTML = L.map(x => `<div class="card line"><div class="kicker">${esc(x.line)} line</div><h3>The ${esc(x.line === 'Lewis' ? 'Lewises' : x.line + 's')}</h3><p class="f">Descended from ${esc(x.founders)} and their children:</p><ol class="kids">${x.kids.map((k, i) => `<li><span class="num">${String(i + 1).padStart(2, '0')}</span><span>${esc(k)}</span></li>`).join('')}</ol></div>`).join('');
  const MEET = 'Where the two lines meet';
  const meet = (F.names || []).find(n => n.name === MEET);
  $('#meet').hidden = !meet;
  $('#meet').textContent = meet ? MEET + ': ' + meet.note : '';
  $('#names').innerHTML = (F.names || []).filter(n => n.name !== MEET).map(n => `<div class="card name"><h3>${esc(n.name)}</h3><p>${esc(n.note)}</p>${n.question ? `<div class="q">${esc(n.question)}</div>` : ''}</div>`).join('');
  const roll = (F.roll || []).slice().sort((a, b) => String(a.household).localeCompare(String(b.household)));
  $('#roll').innerHTML = roll.length ? roll.map(r => `<div class="who"><b>${esc(r.household)}</b><span>${esc(r.branch)}${r.place ? ' · ' + esc(r.place) : ''}${Number(r.count) > 0 ? ' · ' + Number(r.count) + (Number(r.count) === 1 ? ' person' : ' people') : ''}</span></div>`).join('') : `<p class="empty">${LINKMODE ? 'Registrations are coming in. The list of households will appear here on the full website.' : 'No households yet. Be the first one on the list.'}</p>`;
  const groups = { stories: 'story', memoriam: 'memoriam', veterans: 'veteran', directory: 'directory', photos: 'photo', market: 'market' };
  Object.entries(groups).forEach(([list, type]) => {
    const items = (F.entries || []).filter(e => e.type === type);
    $('#list-' + list).innerHTML = items.length ? items.map(CARD[type]).join('') : `<p class="empty">${LINKMODE ? 'Sharing opens soon on the full website.' : EMPTY[type]}</p>`;
    if (type === 'photo') renderStrip(items);
  });
  renderCounts(); renderInfo();
}
/* Photos: a small version for cards and the strip, the large one only when someone taps to open it. data-retry covers
   the few seconds Google Drive needs to make a preview of a brand-new upload. */
const img = (e, alt) => e.photo ? `<img src="${esc(e.thumb || e.photo)}" alt="${esc(alt || '')}" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-retry>` : '';
const galleryImg = e => e.photo ? `<a class="ph-open" href="${esc(e.photo)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" aria-label="Open the full-size photo">${img(e, e.title || 'Family photo')}</a>` : '';
const by = e => `<div class="by"><span>${e.by ? 'Shared by ' + esc(e.by) : 'Shared by family'}</span><span class="num">${esc(fmtDate(e.posted))}</span></div>`;
const CARD = {
  story: e => `<div class="entry"><div class="meta">${esc(e.subtitle || 'Family story')}</div><h3>${esc(e.title || 'A family story')}</h3><p>${esc(e.body)}</p>${by(e)}</div>`,
  memoriam: e => `<div class="entry">${img(e, e.title)}<div class="meta">${esc(e.meta)}</div><h3>${esc(e.title)}</h3>${e.subtitle ? `<p><em>“${esc(e.subtitle)}”</em></p>` : ''}${e.contact ? `<p>${esc(e.contact)}</p>` : ''}<p>${esc(e.body)}</p>${by(e)}</div>`,
  veteran: e => `<div class="entry">${img(e, e.title)}<div class="meta">${esc(e.meta)}</div><h3>${esc(e.title)}</h3>${e.subtitle ? `<p>${esc(e.subtitle)}</p>` : ''}<p>${esc(e.body)}</p>${by(e)}</div>`,
  directory: e => `<div class="entry">${img(e, e.title)}<div class="meta">${esc(e.meta)}</div><h3>${esc(e.title)}</h3><p><b style="color:var(--text);font-weight:500">${esc(e.subtitle)}</b></p><p>${esc(e.body)}</p>${e.contact ? `<p>${esc(e.contact)}</p>` : ''}${by(e)}</div>`,
  market: e => `<div class="entry">${img(e, e.title)}<div class="meta">${esc(e.meta)}</div><h3>${esc(e.title)}</h3>${e.subtitle ? `<p>From ${esc(e.subtitle)}</p>` : ''}<p>${esc(e.body)}</p>${e.contact ? `<p>Contact: ${esc(e.contact)}</p>` : ''}${by(e)}</div>`,
  photo: e => `<figure class="photo">${galleryImg(e)}<figcaption><b>${esc(e.title || 'Family photo')}</b>${e.meta ? ' · ' + esc(e.meta) : ''}${e.subtitle ? ' · ' + esc(e.subtitle) : ''}${e.body ? '<br>' + esc(e.body) : ''}${by(e)}</figcaption></figure>`
};
const EMPTY = { story: 'No stories yet. Share the first one.', memoriam: 'No tributes yet.', veteran: 'No veterans added yet.', directory: 'No one has added themselves yet.', market: 'No listings yet.', photo: 'No photos yet. Add the first one below.' };
function renderStrip(items){
  const pics = items.filter(i => i.photo).slice(0, 14);
  const words = '<span>Our roots are our ancestors.</span><span>Our branches are our children.</span><span>Our story is our legacy.</span>';
  const inner = pics.length ? pics.map(p => `<img src="${esc(p.thumb || p.photo)}" alt="" decoding="async" referrerpolicy="no-referrer" data-retry>`).join('') + words : words + words;
  $('#strip').innerHTML = inner + inner;
}

/* ---------- registration form ---------- */
const NEW_PERSON = () => ({ name: '', band: 'a23', age: '', shirt: '', diet: '' });
let attendees = [NEW_PERSON()];
const SHIRTS = ['Youth S','Youth M','Youth L','XS','S','M','L','XL','2XL','3XL','4XL','No shirt'];
/* Dietary needs are asked per person so the caterer knows who needs what. 'None' is stored as blank. */
const DIETS = ['Vegetarian','Vegan','Kosher','Halal','Gluten-free','Diabetic-friendly','Other (tell us below)'];
function renderAttendees(){
  $('#attendees').innerHTML = attendees.map((a, i) => `<div class="att">
    <div class="nm"><label for="a-n${i}">Full name</label><input id="a-n${i}" data-i="${i}" data-k="name" value="${esc(a.name)}"></div>
    <div><label for="a-b${i}">Age group</label><select id="a-b${i}" data-i="${i}" data-k="band">${FEE_BANDS.map(b => `<option value="${b.key}" ${a.band === b.key ? 'selected' : ''}>${b.pick}</option>`).join('')}</select></div>
    <div><label for="a-a${i}">Age</label><input id="a-a${i}" data-i="${i}" data-k="age" inputmode="numeric" value="${esc(a.age)}"></div>
    <div><label for="a-s${i}">${esc(WORDS.shirtLabel || 'T-shirt')}</label><select id="a-s${i}" data-i="${i}" data-k="shirt"><option value="">Size</option>${SHIRTS.map(s => `<option ${a.shirt === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
    <div>${i ? `<button type="button" class="btn quiet sm" data-rm="${i}" aria-label="Remove person ${i + 1}">Remove</button>` : ''}</div>
    <div class="diet"><label for="a-d${i}">Dietary needs</label><select id="a-d${i}" data-i="${i}" data-k="diet"><option value="">None</option>${DIETS.map(d => `<option ${a.diet === d ? 'selected' : ''}>${d}</option>`).join('')}</select></div></div>`).join('');
  updateSummary();
}
['input', 'change'].forEach(ev => $('#attendees').addEventListener(ev, e => {
  const t = e.target; if (t.dataset.i == null) return;
  const a = attendees[+t.dataset.i]; a[t.dataset.k] = t.value;
  if (t.dataset.k === 'age' && /^\d{1,3}$/.test(t.value.trim())){ a.band = bandOf('', t.value); const sel = $('#a-b' + t.dataset.i); if (sel) sel.value = a.band; }
  /* Fees go by age. Picking a group that the typed age does not belong to clears the age, so the two never disagree. */
  if (t.dataset.k === 'band' && /^\d{1,3}$/.test(String(a.age || '').trim()) && bandOf('', a.age) !== t.value){ a.age = ''; const box = $('#a-a' + t.dataset.i); if (box) box.value = ''; }
  updateSummary();
}));
$('#attendees').addEventListener('click', e => { const r = e.target.dataset && e.target.dataset.rm; if (r != null){ attendees.splice(+r, 1); renderAttendees(); } });
$('#addAtt').addEventListener('click', () => { attendees.push(NEW_PERSON()); renderAttendees(); $('#a-n' + (attendees.length - 1)).focus(); });
$('#dayChecks').innerHTML = DAYS.map(d => `<label class="check"><input type="checkbox" name="day" value="${d.key}" checked> <span><b style="font-weight:600">${d.label}</b><br><span class="hint">${d.long}</span></span></label>`).join('');
['#fArrive', '#fDepart'].forEach(s => $(s).addEventListener('change', updateSummary));
function nights(a, d){ const n = Math.round((new Date(d + 'T12:00:00') - new Date(a + 'T12:00:00')) / 864e5); return isNaN(n) || n < 0 ? 0 : n; }
function updateSummary(){
  const named = attendees.filter(a => a.name.trim());
  const ad = named.filter(a => adultBand(a.band)).length, ch = named.length - ad;
  $('#sAdults').textContent = ad; $('#sKids').textContent = ch;
  $('#sNights').textContent = nights($('#fArrive').value, $('#fDepart').value);
  $('#sTotal').textContent = feeSet() ? money(named.reduce((t, a) => t + (feeOf(a.band) || 0), 0)) : 'TBA';
}
function collectReg(){
  const v = s => $(s).value.trim();
  return { first: v('#fFirst'), middle: v('#fMiddle'), last: v('#fLast'), birthSurname: v('#fBirth'), preferred: v('#fPreferred'),
    email: v('#fEmail'), phone: v('#fPhone'), city: v('#fCity'), state: v('#fState'),
    branch: $('#fBranch').value, parents: v('#fParents'), grandparent: v('#fGrand'), spouse: v('#fSpouse'),
    attendees: attendees.filter(a => a.name.trim()).map(a => ({ name: a.name.trim(), ageBand: a.band, band: (FEE_BANDS.find(b => b.key === a.band) || FEE_BANDS[0]).legacy, age: String(a.age || '').trim(), shirt: a.shirt, diet: a.diet || '' })),
    days: $$('input[name="day"]:checked').map(x => x.value), arrive: $('#fArrive').value, depart: $('#fDepart').value,
    lodging: $('#fLodging').value, needs: v('#fNeeds'), travelAck: $('#fTravel').checked, showOnList: $('#fShow').checked };
}
function fillReg(r){
  const set = (s, v) => { if (v != null && v !== '') $(s).value = v; };
  set('#fFirst', r.first); set('#fMiddle', r.middle); set('#fLast', r.last); set('#fBirth', r.birthSurname); set('#fPreferred', r.preferred);
  set('#fEmail', r.email); set('#fPhone', r.phone); set('#fCity', r.city); set('#fState', r.state);
  set('#fBranch', r.branch); set('#fParents', r.parents); set('#fGrand', r.grandparent); set('#fSpouse', r.spouse);
  set('#fArrive', r.arrive); set('#fDepart', r.depart); set('#fLodging', r.lodging); set('#fNeeds', r.needs);
  $('#fTravel').checked = true; $('#fShow').checked = r.showOnList !== false;
  $$('input[name="day"]').forEach(x => x.checked = (r.days || []).includes(x.value));
  attendees = (r.attendees && r.attendees.length) ? r.attendees.map(a => ({ diet: '', ...a, band: bandOf(a.band, a.age) })) : [NEW_PERSON()];
  renderAttendees();
  $('#regTitle').textContent = 'Update your registration';
  $('#regSubmit').textContent = 'Save changes';
  renderEditing();
}
/* One phone often signs up more than one household (a daughter registers her mother too). While this device remembers a
   household, the form changes that household. These say so plainly and give a way to start a new one, so one family's
   registration is never saved over another's by accident. */
const householdName = () => S.mine ? ((S.mine.reg.preferred || S.mine.reg.first) + ' ' + S.mine.reg.last).trim() + ' household' : '';
function renderEditing(){
  const box = $('#regEditing'); if (!box) return;
  box.hidden = !S.mine;
  if (S.mine) box.innerHTML = `You are changing the registration of the <b>${esc(householdName())}</b>. Signing up a different household on this device? <button type="button" class="linkish" data-new-household>Start a new registration</button>.`;
}
function newHousehold(keepForm){
  const old = householdName();
  if (S.mine) S.prev = { email: String(S.mine.reg.email || '').toLowerCase(), name: old };   // each household needs its own email
  S.token = ''; S.mine = null; S.emailOk = false; store.set('lr-token', null);
  if (!keepForm){ $('#regForm').reset(); attendees = [NEW_PERSON()]; renderAttendees(); }
  $('#regTitle').textContent = 'Register your household'; $('#regSubmit').textContent = 'Save registration';
  $('#regDone').hidden = true; const sw = $('#regSwitch'); if (sw) sw.hidden = true;
  markMissing([]); renderEditing(); renderMe(); updateSummary();
  if (!keepForm) say($('#regMsg'), old ? 'Ready for a new household. The ' + old + ' is still saved: open it again with the private link in its email.' : '', true);
}
document.addEventListener('click', e => {
  if (e.target.closest('[data-new-household]')){
    newHousehold(false);
    if (location.hash !== '#register') location.hash = '#register'; else window.scrollTo(0, 0);
    setTimeout(() => { try { $('#fFirst').focus({ preventScroll: true }); } catch (_) {} }, 100);
  } else if (e.target.closest('[data-save-new]')){ S.saveAsNew = true; $('#regSwitch').hidden = true; $('#regSubmit').click(); }   // the remembered household is let go only once the new one is saved
  else if (e.target.closest('[data-save-same]')){ S.emailOk = true; $('#regSwitch').hidden = true; $('#regSubmit').click(); }
});
/* A failed save scrolls to the first thing missing, which on a phone can be several screens from the message under the
   Save button. So the message also shows in a bar fixed to the bottom of the screen, and each missing field is outlined. */
let toastTimer = 0;
function toast(text){
  const t = $('#toast'); if (!t) return;
  clearTimeout(toastTimer); t.textContent = text || ''; t.hidden = !text;
  if (text) toastTimer = setTimeout(() => { t.hidden = true; }, 9000);
}
function markMissing(sels){
  $$('#regForm .bad-field').forEach(el => { el.classList.remove('bad-field'); el.removeAttribute('aria-invalid'); });
  sels.forEach(sel => {
    const el = document.querySelector(sel); if (!el) return;
    const box = el.type === 'checkbox' ? (el.name === 'day' ? $('#dayChecks') : el.closest('.check')) : el;
    if (!box) return;
    box.classList.add('bad-field'); if (box === el) el.setAttribute('aria-invalid', 'true');
  });
}
['input', 'change'].forEach(ev => $('#regForm').addEventListener(ev, e => {
  const b = e.target.closest && e.target.closest('.bad-field');
  if (b){ b.classList.remove('bad-field'); e.target.removeAttribute('aria-invalid'); }
}));
let lostTry = '';   // the email of a registration whose answer never came back: the retry may find it already saved
function say(el, text, ok){ el.className = 'msg ' + (ok ? 'ok' : 'err'); el.textContent = text; }
function privateLink(){ return location.origin + location.pathname + '?' + (S.code ? 'c=' + encodeURIComponent(S.code) + '&' : '') + 't=' + encodeURIComponent(S.token) + '#me'; }   // no code: registered with open registration
/* The registration code is printed in groups of 4, the same way the email shows it. */
function groupCode(t){ return String(t || '').replace(/(.{4})/g, '$1 ').trim(); }
/* Copy to the clipboard from a button; the clipboard can be unavailable (http, old browsers), so say what to do instead. */
function copyBtn(btn, text, fallback){
  btn.addEventListener('click', async () => { try { await navigator.clipboard.writeText(text); btn.textContent = 'Copied'; } catch (_) { btn.textContent = fallback; } });
}

$('#regForm').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('#regMsg'), r = collectReg(), miss = [], at = [];
  const need = (bad, label, sel) => { if (bad){ miss.push(label); at.push(sel); } };
  need(!r.first, 'first name', '#fFirst'); need(!r.last, 'last name', '#fLast');
  need(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email), 'a valid email', '#fEmail');
  need(r.phone.replace(/\D/g, '').length < 10, 'a cell phone number', '#fPhone');   // at least 10 digits; the server checks the same
  need(!r.city || !r.state, 'city and state', r.city ? '#fState' : '#fCity'); need(!r.branch, 'branch', '#fBranch');
  need(!r.attendees.length, 'at least one person attending', '#attendees input');
  need(!r.days.length, 'at least one day', '#regForm input[name="day"], #regForm [data-day]'); need(!r.travelAck, 'the travel box', '#fTravel');
  if (miss.length){
    say(msg, 'Still needed: ' + miss.join(', ') + '.', false);
    toast('Still needed: ' + miss.join(', ') + '.'); markMissing(at);
    const el = document.querySelector(at[0]);   // take them straight to the first thing missing
    if (el){ el.scrollIntoView({ behavior: 'smooth', block: 'center' }); setTimeout(() => { try { el.focus({ preventScroll: true }); } catch (_) {} }, 350); }
    return;
  }
  markMissing([]); toast('');
  if (LINKMODE){ linkOutSubmit(r); return; }
  const btn = $('#regSubmit'), asNew = !!S.saveAsNew; S.saveAsNew = false;
  /* This device remembers a household whose details did not load (a weak signal when the page opened). Saving now would
     write over it without anyone seeing whose it is, so fetch it first; if it cannot be fetched, save nothing. */
  if (S.token && !S.mine){
    btn.disabled = true; say(msg, 'Checking this device’s saved registration…', true);
    try {
      const d = await api('mine', { token: S.token });
      if (d.ok){ S.mine = d.mine; renderEditing(); renderMe(); }
      else if (d.error === 'token'){ S.token = ''; store.set('lr-token', null); }
      else { say(msg, d.message || 'We could not check this device’s saved registration. Please try again in a moment.', false); btn.disabled = false; return; }
    } catch (err) { say(msg, failText(err), false); btn.disabled = false; return; }
    btn.disabled = false;
  }
  /* Each household needs its own email: the address is how a household is found again. */
  if (!S.token && S.prev && S.prev.email && r.email.toLowerCase() === S.prev.email){
    const text = 'The ' + S.prev.name + ' already uses this email address. Each household needs its own. If this person has no email of their own, add them to your own registration instead, or email the committee. To change the ' + S.prev.name + ' itself, open the private link in its email, or use Email my link on My Registration.';
    say(msg, text, false); toast(text); markMissing(['#fEmail']);
    const el = $('#fEmail'); el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    return;
  }
  /* A different email on a remembered household is how one household gets saved over another. Ask which was meant. */
  const sw = $('#regSwitch');
  if (S.mine && !S.emailOk && !asNew && sw && r.email.toLowerCase() !== String(S.mine.reg.email || '').toLowerCase()){
    sw.hidden = false;
    sw.innerHTML = `<p style="margin:0 0 10px"><b>Is this a different household?</b> This device is signed in to the ${esc(householdName())} (${esc(S.mine.reg.email)}), and you typed a different email.</p>
      <div class="row"><button type="button" class="btn sm" data-save-new>Save as a new household</button><button type="button" class="btn quiet sm" data-save-same>Change the ${esc(householdName())}</button></div>`;
    say(msg, 'Choose one of the two buttons above.', false);
    sw.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    return;
  }
  if (sw) sw.hidden = true;
  btn.disabled = true; say(msg, 'Saving…', true);
  const sendToken = asNew ? '' : S.token;   // "Save as a new household" sends no token; the remembered one is kept until the save succeeds
  try {
    const was = !asNew && !!S.mine;
    let res = await api('register', { token: sendToken, reg: r });
    /* "busy" means the server was saving other registrations and wrote nothing of ours, so trying again is safe. */
    for (let i = 0; i < 3 && res && res.error === 'busy'; i++){
      say(msg, 'Lots of cousins are registering right now. Holding your place and trying again…', true);
      await new Promise(done => setTimeout(done, 4000));
      res = await api('register', { token: sendToken, reg: r });
    }
    if (!res.ok){
      if (res.error === 'exists' && lostTry === r.email.toLowerCase()){
        /* The first try reached the server but its answer never reached this phone. They are registered; say so. */
        lostTry = '';
        const d = $('#regDone'); d.hidden = false;
        d.innerHTML = `<h3>You're registered. Welcome home.</h3><p class="hint">We have a registration under ${esc(r.email)}: your first try reached us after all. We emailed its private link to that address. Open that email and press <b>Open my registration</b> to see the household, change it and report payments. If you have two emails from us, use the newest one.</p>
          <p class="hint" style="margin-top:10px">No email after a few minutes? Check your spam folder, then use Email my link on <a href="#me">My Registration</a>.</p>`;
        say(msg, 'You are registered. Your private link is in your email.', true);
        d.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
      } else say(msg, res.message || 'That did not save. Please try again.', false);
      btn.disabled = false; return;
    }
    lostTry = ''; S.emailOk = false;
    if (asNew && S.mine) S.prev = { email: String(S.mine.reg.email || '').toLowerCase(), name: householdName() };
    if (res.token){ S.token = res.token; store.set('lr-token', res.token); }
    S.mine = res.mine; fillReg(S.mine.reg); renderMe();
    say(msg, was ? 'Saved.' : 'You are registered.', true);
    if (!was){
      const d = $('#regDone'), showCode = hasFamily() && !!S.code; d.hidden = false;   // registered without the code: it is only in the email
      d.innerHTML = `<h3>You're registered. Welcome home.</h3><p class="hint">${WORDS.doneText ? esc(WORDS.doneText).split('[their email]').join(esc(r.email)) : 'We emailed your private link to ' + esc(r.email) + '. Use it to come back, change your registration and report payments. This device will remember you too.'}</p><div class="linkbox">${esc(privateLink())}</div><div class="row"><button type="button" class="btn quiet sm" id="copyLink">Copy my link</button><a class="btn sm" href="#me">Go to My Registration</a></div>
        ${showCode ? `<p class="hint" style="margin-top:18px">If the link does not open, type these two codes on <a href="#me">My Registration</a>. They are in your email too.</p>
        <div class="row" style="margin-top:8px"><span class="hint" style="min-width:140px">Family code</span><b class="num" style="font-weight:500">${esc(S.code)}</b><button type="button" class="btn quiet sm" id="copyCode">Copy</button></div>`
        : `<p class="hint" style="margin-top:18px">If the link does not open, type the family code and the registration code from your email on <a href="#me">My Registration</a>.</p>`}
        <div class="row" style="margin-top:8px"><span class="hint" style="min-width:140px">Registration code</span><b class="num" style="font-weight:500;word-break:break-all">${esc(groupCode(S.token))}</b><button type="button" class="btn quiet sm" id="copyToken">Copy</button></div>`;
      copyBtn($('#copyLink'), privateLink(), 'Select the link above to copy it');
      if (showCode) copyBtn($('#copyCode'), S.code, 'Select the text to copy it');
      copyBtn($('#copyToken'), groupCode(S.token), 'Select the text to copy it');
      d.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    }
    loadFamily(true);
  } catch (err) {
    if ((asNew || !S.mine) && err && (err.code === 'timeout' || err.code === 'network')) lostTry = r.email.toLowerCase();
    say(msg, err && err.code === 'timeout' ? REG_SLOW : failText(err), false);
  }
  btn.disabled = false;
});

function linkOutSubmit(r){
  const msg = $('#regMsg'), d = $('#regDone');
  if (!LINK){ say(msg, 'Registration opens very soon. Please check back, or email the committee.', false); return; }
  const data = {}; Object.entries(r).forEach(([k, v]) => { if (v !== '' && v != null && !(Array.isArray(v) && !v.length)) data[k] = v; });
  const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(data)))).replace(/\+/g, '-').replace(/\//g, '_');
  const url = LINK + '?action=signup&c=' + encodeURIComponent(S.code) + '&d=' + encodeURIComponent(b64);
  const names = r.attendees.map(a => esc(a.name)).join(', ');
  d.hidden = false;
  d.innerHTML = `<h3>One last step</h3><p class="hint">You're registering <b>${names}</b>. Press the button below. It opens a page that sends your registration to the committee and confirms it.</p>
    <div class="row" style="margin-top:12px"><a class="btn" id="sendReg" href="${esc(url)}" target="_blank" rel="noopener">Send my registration ↗</a></div>
    <p class="hint" id="sendNote" style="margin-top:10px">Nothing is sent until you press it. Pressing it twice won't register you twice.</p>
    <p class="hint" style="margin-top:6px">If Google says “unable to open the file”, your browser is signed in to more than one Google account. Right-click the button (long-press on a phone), choose <b>Open link in incognito window</b>, and it will go through.</p>
    <div class="row" style="margin-top:10px"><button type="button" class="btn quiet sm" id="regAnother" hidden>Register another household</button></div>`;
  $('#sendReg').addEventListener('click', () => { $('#sendNote').textContent = 'Sent. Check the page that opened for your confirmation. If no page opened, press the button again.'; $('#regAnother').hidden = false; });
  $('#regAnother').addEventListener('click', () => {
    $('#regForm').reset(); attendees = [NEW_PERSON()]; renderAttendees();
    d.hidden = true; d.innerHTML = ''; say($('#regMsg'), '', true); $('#fFirst').focus();
    $('[data-view="register"]').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth' });
  });
  say(msg, 'Almost done: press "Send my registration" above.', true);
  d.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
}

/* ---------- my registration ---------- */
const TOKEN_BAD = 'That registration code did not match. Check it against your email, or use Email my link below.';
/* The "codes from your email" form on the empty My Registration page. The family-code field only shows when the site
   does not know the family code yet (no link opened, nothing typed at a gate). */
function renderMeEntry(){
  const wrap = $('#meCodeWrap');
  if (wrap) wrap.hidden = !!S.code && !S.codeBad;   // a code the server refused does not count as having one
}
function renderMe(){
  const m = S.mine, wait = !m && !!S.mineLoading;   // a remembered household is on its way: do not show the "find it" form meanwhile
  $('#meEmpty').hidden = !!m || wait; $('#meBody').hidden = !m;
  const waitBox = $('#meWait'); if (waitBox) waitBox.hidden = !wait;
  renderMeEntry();
  if (!m){
    $('#meStatus').innerHTML = ''; $('#meTitle').textContent = 'Your household';
    if (S.tokenBad && $('#meMsg')) say($('#meMsg'), TOKEN_BAD, false);
    return;
  }
  const r = m.reg, s = m.summary;
  const tone = /Paid in full/.test(s.status) ? 'ok' : /awaiting|announced/.test(s.status) ? 'info' : /Partially|pending/.test(s.status) ? 'warn' : '';
  $('#meTitle').textContent = (r.preferred || r.first) + ' ' + r.last + ' household';
  $('#meStatus').innerHTML = `<span class="pill ${tone}">${esc(s.status)}</span>`;
  const att = r.attendees || [];
  const adults = att.filter(a => adultBand(bandOf(a.band, a.age))).length;
  $('#meStats').innerHTML = [['Ages 16+', adults], ['Under 16', att.length - adults], ['Nights', r.nights], ['Total due', money(s.due)], ['Confirmed', money(s.confirmed)], ['Balance', money(s.balance)]]
    .map(([k, v]) => `<div class="stat"><b class="num">${esc(v)}</b><span>${k}</span></div>`).join('');
  $('#meId').hidden = !m.householdId;
  $('#meId').innerHTML = m.householdId ? `Household ID: <b class="num">${esc(m.householdId)}</b>. Put it in the note when you pay, so the committee can match your payment.` : '';
  $('#meReports').innerHTML = (m.payments || []).length ? m.payments.slice().reverse().map(p => {
    const pill = p.status === 'Confirmed' ? `<span class="pill ok">Confirmed${p.confirmedOn ? ' ' + esc(fmtDate(p.confirmedOn)) : ''}</span>` : p.status === 'Not received' ? '<span class="pill bad">Not received yet. Contact the committee</span>' : '<span class="pill info">Awaiting confirmation</span>';
    return `<div class="pay-line"><div><b class="num">${money(p.amount)}</b> <span class="hint">${esc(p.method)}${p.date ? ' · sent ' + esc(fmtDate(p.date)) : ''}${p.ref ? ' · #' + esc(p.ref) : ''}</span></div>${pill}</div>`;
  }).join('') : '<p class="empty">No payments reported yet.</p>';
  const reqs = m.requests || [], rb = $('#meRequests');
  if (rb) rb.innerHTML = reqs.map(q => {
    const pill = q.status === 'Done' ? '<span class="pill ok">Done</span>' : q.status === 'Won’t do' ? '<span class="pill">Closed</span>' : q.status === 'In progress' ? '<span class="pill info">In progress</span>' : '<span class="pill warn">Sent</span>';
    return `<div class="pay-line"><div><span class="hint">${q.created ? esc(fmtDate(q.created)) + ' · ' : ''}</span>${esc(q.request)}${q.reply ? `<br><span class="hint">Committee: ${esc(q.reply)}</span>` : ''}</div>${pill}</div>`;
  }).join('');
}
$('#pDate').value = new Date().toISOString().slice(0, 10);
$('#payBtn').addEventListener('click', async () => {
  const msg = $('#payMsg'), amount = Number($('#pAmount').value);
  if (!S.mine){ say(msg, 'Register first, then report your payment.', false); return; }
  if (!(amount > 0)){ say(msg, 'Enter the amount you sent.', false); return; }
  $('#payBtn').disabled = true; say(msg, 'Sending…', true);
  try {
    const res = await api('report', { token: S.token, payment: { amount, method: $('#pMethod').value, date: $('#pDate').value, ref: $('#pRef').value.trim(), note: $('#pNote').value.trim() } });
    if (!res.ok) say(msg, res.message || 'That did not save.', false);
    else { S.mine = res.mine; renderMe(); ['#pAmount', '#pRef', '#pNote'].forEach(s => $(s).value = ''); say(msg, 'Reported. It shows as confirmed once the committee sees it arrive.', true); }
  } catch (err) { say(msg, err && err.code === 'timeout' ? PAY_SLOW : failText(err), false); }
  $('#payBtn').disabled = false;
});
/* A change the family cannot make on the form goes to the committee's Requests inbox (the back office). */
$('#reqBtn').addEventListener('click', async () => {
  const msg = $('#reqMsg'), text = $('#reqText').value.trim();
  if (!S.mine){ say(msg, 'Open your registration first, then send your request.', false); return; }
  if (text.length < 5){ say(msg, 'Tell the committee what you would like changed.', false); return; }
  $('#reqBtn').disabled = true; say(msg, 'Sending…', true);
  try {
    const res = await api('request', { token: S.token, request: text });
    if (!res.ok) say(msg, res.message || 'That did not send.', false);
    else { if (res.mine){ S.mine = res.mine; renderMe(); } $('#reqText').value = ''; say(msg, res.message || 'Sent to the committee.', true); }
  } catch (err) { say(msg, failText(err), false); }
  $('#reqBtn').disabled = false;
});
$('#lostBtn').addEventListener('click', async () => {
  const msg = $('#lostMsg'), email = $('#lostEmail').value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){ say(msg, 'Enter the email you registered with.', false); return; }
  /* No family code on this device yet: the one typed in the Family code box just above counts. */
  if (S.codeBad){ S.code = ''; renderMeEntry(); }   // a refused code in memory must not be sent again in place of the one typed now
  const typed = $('#meCode') ? $('#meCode').value.trim().toLowerCase() : '', hadCode = !!S.code;
  if (!S.code && typed) S.code = typed;
  if (!S.code && !regOpen()){ say(msg, 'Type the family code in the box above first, or open the link the committee sent you, so we know you are family.', false); if ($('#meCode')) $('#meCode').focus(); return; }
  $('#lostBtn').disabled = true;
  try {
    const res = await api('resend', { email });
    if (res && res.error === 'code'){ S.code = ''; renderMeEntry(); say(msg, 'That family code is not right. Type it in the Family code box above, as it is in the message the committee sent you.', false); if ($('#meCode')) $('#meCode').focus(); }
    else { say(msg, res.message || 'Check your inbox.', !!res.ok); if (res.ok && !hadCode && S.code){ store.set('lr-code', S.code); loadFamily(true); } }
  } catch (err) { if (!hadCode) S.code = ''; say(msg, failText(err), false); }
  $('#lostBtn').disabled = false;
});
/* Typed codes from the email: the family code opens the family pages, the registration code opens this household.
   The registration code loses spaces and hyphens (the email shows it in groups of 4); the family code is only trimmed and
   lowercased, the same as the gates and codeOk_ on the server, so a code with a hyphen in it still matches. */
const normCode = v => String(v || '').replace(/[\s-]/g, '').toLowerCase();
/* People paste more than the code: the whole link, the words in front of it, a full stop after it. Find the code inside. */
function pickToken(v){
  const s = String(v || '').trim().toLowerCase(), link = /[?&]t=([a-f0-9]{32,64})/.exec(s);
  if (link) return link[1];
  const groups = /(?:^|[^a-f0-9])((?:[a-f0-9]{4}[\s-]+){7}[a-f0-9]{4})(?![a-f0-9])/.exec(s);   // eight groups of four, as the email prints it
  if (groups) return normCode(groups[1]);
  const flat = normCode(s), runs = flat.match(/[a-f0-9]{32,}/g);
  if (!runs) return flat;
  const run = runs[runs.length - 1];
  return run.length >= 64 ? run.slice(-64) : run.slice(-32);
}
function pickCode(v){
  const m = /[?&]c(?:ode)?=([^&#\s]+)/i.exec(String(v || ''));
  if (!m) return '';
  try { return decodeURIComponent(m[1]).trim().toLowerCase(); } catch (_) { return m[1].trim().toLowerCase(); }
}
async function openByCodes(){
  const msg = $('#meMsg'), btn = $('#meGo');
  const raw = $('#meToken').value, token = pickToken(raw);
  const code = $('#meCode').value.trim().toLowerCase() || pickCode(raw) || S.code;
  if (!code){ say(msg, 'Enter the family code from your email.', false); $('#meCode').focus(); return; }
  if (token.length < 32 || !/^[a-f0-9]+$/.test(token)){ say(msg, 'That registration code looks incomplete. It is 32 letters and numbers, usually shown in groups of 4.', false); $('#meToken').focus(); return; }
  S.code = code; S.token = token; store.set('lr-code', code); store.set('lr-token', token);
  S.mine = null; S.codeBad = false; S.tokenBad = false; S.tokenTyped = true;
  btn.disabled = true; say(msg, 'Opening your registration…', true);
  try { await loadFamily(); } catch (_) {}
  btn.disabled = false; S.tokenTyped = false;
  if (S.codeBad){ S.code = ''; renderMeEntry(); say(msg, 'That family code is not right. Check it against your email.', false); $('#meCode').focus(); return; }
  if (S.tokenBad){ S.tokenBad = false; say(msg, TOKEN_BAD, false); $('#meToken').focus(); return; }
  if (!S.mine){ say(msg, S.family ? 'We could not open your registration just now. Please try again.' : failText(), false); return; }
  $('#meToken').value = ''; $('#meCode').value = ''; say(msg, '', true);
}
if ($('#meGo')){
  $('#meGo').addEventListener('click', openByCodes);
  ['#meCode', '#meToken'].forEach(sel => $(sel).addEventListener('keydown', e => { if (e.key === 'Enter'){ e.preventDefault(); openByCodes(); } }));
}

/* ---------- sharing stories, tributes, photos ---------- */
const FORM = {
  stories:   { type: 'story',     by: 'st-by', map: { title: 'st-title', subtitle: 'st-about', body: 'st-body' }, need: 'st-body', needMsg: 'Write the story first.' },
  memoriam:  { type: 'memoriam',  by: 'me-by', map: { title: 'me-name', subtitle: 'me-nick', meta: 'me-dates', contact: 'me-rel', body: 'me-body' }, need: 'me-name', needMsg: 'Add their name first.', photo: 'me-photo' },
  veterans:  { type: 'veteran',   by: 've-by', map: { title: 've-name', subtitle: 've-rank', meta: ['ve-branch', 've-years'], body: 've-body' }, need: 've-name', needMsg: 'Add a name first.', photo: 've-photo' },
  directory: { type: 'directory', by: 'di-by', map: { title: 'di-name', subtitle: 'di-work', meta: 'di-where', contact: 'di-contact', body: 'di-body' }, need: 'di-name', needMsg: 'Add a name first.', photo: 'di-photo' },
  market:    { type: 'market',    by: 'mk-by', map: { title: 'mk-item', subtitle: 'mk-seller', meta: 'mk-price', contact: 'mk-contact', body: 'mk-body' }, need: 'mk-item', needMsg: 'Name the product or service first.', photo: 'mk-photo' },
  photos:    { type: 'photo',     by: 'ph-by', map: { title: 'ph-who', meta: 'ph-year', subtitle: 'ph-where', body: 'ph-body' }, needPhoto: true, needMsg: 'Choose a photo first.', photo: 'ph-photo' }
};
/* ---------- photo uploads ----------
   Every picture is checked, then redrawn in the browser as a JPEG of at most 1600 px before it is sent. That keeps
   uploads small on phone data, removes hidden location data (EXIF/GPS), and turns iPhone HEIC photos into JPEG.
   The server (Code.gs) checks the same rules again on the real bytes. */
const PHOTO = {
  maxInput: 30 * 1024 * 1024,   // biggest file we try to open on a phone
  maxUpload: 6 * 1024 * 1024,   // what the server accepts: keep equal to PHOTO_MAX_BYTES in Code.gs
  target: 1.5 * 1024 * 1024,    // aim for this so slow connections finish
  maxSide: 1600, quality: 0.82,
  timeout: 150000               // give up waiting after 2.5 minutes; a retry is safe
};
const PHOTO_TYPES = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/pjpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heic', 'image/heic-sequence': 'heic', 'image/heif-sequence': 'heic' };
const PHOTO_EXT = { jpg: 'jpg', jpeg: 'jpg', jfif: 'jpg', png: 'png', webp: 'webp', heic: 'heic', heif: 'heic' };
const mb = n => (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
const userErr = m => Object.assign(new Error(m), { user: true });
function photoKind(file){
  const t = String(file.type || '').toLowerCase();
  if (PHOTO_TYPES[t]) return PHOTO_TYPES[t];
  const ext = (String(file.name || '').toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1];
  // Some browsers leave the type blank for HEIC files; trust the file name only when the type is blank or generic.
  return (!t || t === 'application/octet-stream') && PHOTO_EXT[ext] ? PHOTO_EXT[ext] : null;
}
function checkPhoto(file){
  if (!file) return '';
  if (!photoKind(file)) return 'That file is not a photo we can use. Please choose a JPG, PNG, HEIC or WebP picture.';
  if (!file.size) return 'That file is empty. Please choose the photo again.';
  if (file.size > PHOTO.maxInput) return `That photo is ${mb(file.size)}. Please choose one under ${mb(PHOTO.maxInput)}.`;
  return '';
}
function openImage(file){
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), im = new Image();
    im.onload = () => resolve({ im, done: () => URL.revokeObjectURL(url) });
    im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
    im.src = url;
  });
}
function readB64(blob){
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(',') + 1));
    r.onerror = () => reject(userErr('We could not read that photo. Please choose it again.'));
    r.readAsDataURL(blob);
  });
}
function drawJpeg(im, side, quality){
  const w0 = im.naturalWidth || im.width, h0 = im.naturalHeight || im.height;
  const k = Math.min(1, side / Math.max(w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w0 * k)); c.height = Math.max(1, Math.round(h0 * k));
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);   // see-through PNGs get a white background, not black
  g.imageSmoothingQuality = 'high';
  g.drawImage(im, 0, 0, c.width, c.height);
  const url = c.toDataURL('image/jpeg', quality);
  c.width = c.height = 0;   // hand the memory back right away; iPhones have a tight canvas budget
  if (url.indexOf('data:image/jpeg') !== 0) return null;
  const data = url.slice(url.indexOf(',') + 1);
  return { data, mime: 'image/jpeg', size: Math.floor(data.length * 3 / 4) };
}
async function prepPhoto(file){
  const bad = checkPhoto(file);
  if (bad) throw userErr(bad);
  const kind = photoKind(file);
  let opened;
  try { opened = await openImage(file); }
  catch (e) {
    // This browser cannot open HEIC (most computers). Send the original if it is small enough; Google Drive can show it.
    if (kind === 'heic' && file.size <= PHOTO.maxUpload) return { data: await readB64(file), mime: 'image/heic', size: file.size };
    throw userErr(kind === 'heic'
      ? 'This browser cannot open iPhone HEIC photos, and this one is too big to send as it is. Try sharing it from your iPhone, or save it as a JPG first.'
      : 'That file could not be opened as a photo. Please try a different one.');
  }
  try {
    let side = PHOTO.maxSide, q = PHOTO.quality, out = null;
    for (let i = 0; i < 5; i++){
      out = drawJpeg(opened.im, side, q);
      if (!out) throw userErr('That photo is too large for this device to prepare. Please try a smaller one or a screenshot of it.');
      if (out.size <= PHOTO.target) break;
      side = Math.round(side * 0.82); q = Math.max(0.6, q - 0.06);
    }
    if (out.size > PHOTO.maxUpload) throw userErr('That photo is too large to send. Please try a smaller one.');
    return out;
  } finally { opened.done(); }
}
const newId = () => {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  const a = new Uint8Array(16); (window.crypto || window.msCrypto).getRandomValues(a);
  return [...a].map(b => b.toString(16).padStart(2, '0')).join('');
};

/* Progress bar + picked-photo preview under each photo field (built here so every form gets the same behaviour). */
function progressFor(key){
  let bar = $(`[data-progress="${key}"]`);
  if (!bar){
    const msg = $(`[data-msg="${key}"]`);
    bar = document.createElement('div'); bar.className = 'upbar'; bar.dataset.progress = key; bar.hidden = true;
    bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', 'Upload progress'); bar.innerHTML = '<i></i>';
    msg.parentNode.insertBefore(bar, msg);
  }
  return bar;
}
function setProgress(key, stage, text){
  const bar = progressFor(key), msg = $(`[data-msg="${key}"]`);
  bar.hidden = stage === 'off';
  bar.className = 'upbar ' + (stage === 'send' ? 'run' : stage);
  bar.setAttribute('aria-valuetext', text || '');
  if (text) say(msg, text, true);
}
$$('.msg[data-msg]').forEach(m => { m.setAttribute('role', 'status'); m.setAttribute('aria-live', 'polite'); });
function pickBox(input){
  let box = input.parentNode.querySelector('.pick');
  if (!box){ box = document.createElement('div'); box.className = 'pick'; box.hidden = true; box.innerHTML = '<img alt="" hidden><span></span><button type="button" class="btn quiet sm">Remove</button>'; input.parentNode.appendChild(box);
    box.querySelector('button').addEventListener('click', () => { input.value = ''; showPick(input); input.focus(); }); }
  return box;
}
function showPick(input){
  const box = pickBox(input), f = input.files && input.files[0], pic = box.querySelector('img'), label = box.querySelector('span');
  if (box.dataset.url){ URL.revokeObjectURL(box.dataset.url); delete box.dataset.url; }
  pic.hidden = true; pic.removeAttribute('src');
  if (!f){ box.hidden = true; box.classList.remove('bad'); return; }
  const bad = checkPhoto(f);
  box.hidden = false; box.classList.toggle('bad', !!bad);
  if (bad){ input.value = ''; label.textContent = bad; box.querySelector('button').hidden = true; return; }
  box.querySelector('button').hidden = false;
  label.textContent = `${f.name || 'Photo'} · ${mb(f.size)}` + (f.size > PHOTO.target ? '. We will shrink it so it sends faster.' : '');
  const url = URL.createObjectURL(f); box.dataset.url = url;
  pic.onload = () => { pic.hidden = false; };
  pic.onerror = () => { pic.hidden = true; };   // e.g. HEIC on a computer: no preview, but it can still be sent
  pic.src = url;
}
Object.values(FORM).forEach(F => {
  if (!F.photo) return;
  const input = $('#' + F.photo);
  input.addEventListener('change', () => showPick(input));
  const hint = document.createElement('p'); hint.className = 'hint up-hint';
  hint.textContent = 'JPG, PNG, HEIC or WebP, up to 30 MB. Large photos are shrunk before sending, and location data is removed.';
  input.insertAdjacentElement('afterend', hint);
});
/* While uploads are switched off, hide the optional photo fields too, so nobody fills in a form that cannot send. */
function renderUploadFields(){ Object.values(FORM).forEach(F => { if (F.photo) $('#' + F.photo).closest('.upload').hidden = !PHOTOS_ENABLED; }); }

/* Images from Drive can 404 for a few seconds right after an upload. Try again twice, then say so. */
document.addEventListener('error', e => {
  const im = e.target;
  if (!im || im.tagName !== 'IMG' || !im.hasAttribute('data-retry')) return;
  const n = Number(im.dataset.tries || 0);
  if (n >= 2){
    const box = im.closest('.photo, .entry');
    im.hidden = true;
    if (box && !box.querySelector('.img-wait')) im.insertAdjacentHTML('afterend', '<div class="img-wait">Photo is still processing. Refresh in a minute.</div>');
    return;
  }
  im.dataset.tries = String(n + 1);
  setTimeout(() => { im.src = im.src.replace(/([?&])r=\d+/, '$1').replace(/[?&]$/, '') + '&r=' + Date.now(); }, 4000 * (n + 1));
}, true);

/* ---------- share buttons ---------- */
const sending = new Set();   // forms with a send in flight: a second tap does nothing
const attempts = {};         // last attempt per form: retrying the same thing reuses its id, so the server will not post it twice
addEventListener('beforeunload', e => { if (sending.size){ e.preventDefault(); e.returnValue = ''; } });
$$('[data-add]').forEach(btn => btn.addEventListener('click', async () => {
  const key = btn.dataset.add, F = FORM[key], msg = $(`[data-msg="${key}"]`);
  if (sending.has(key)) return;
  if (key === 'photos' && !PHOTOS_ENABLED){ say(msg, 'Photo sharing is not open yet. Please check back soon.', false); return; }
  if (!hasFamily()){ say(msg, 'Enter the family code first.', false); return; }
  if (F.need && !$('#' + F.need).value.trim()){ say(msg, F.needMsg, false); return; }
  const input = F.photo && PHOTOS_ENABLED ? $('#' + F.photo) : null;
  const file = input && input.files[0];
  if (F.needPhoto && !file){ say(msg, F.needMsg, false); input.focus(); return; }
  const bad = file && checkPhoto(file);
  if (bad){ say(msg, bad, false); return; }
  if (navigator.onLine === false){ say(msg, 'You seem to be offline. Connect to Wi-Fi or mobile data, then press the button again.', false); return; }
  const fields = {};
  Object.entries(F.map).forEach(([k, id]) => { fields[k] = Array.isArray(id) ? id.map(x => $('#' + x).value.trim()).filter(Boolean).join(' · ') : $('#' + id).value.trim(); });
  const by = $('#' + F.by).value.trim();
  const sig = JSON.stringify([fields, by, file ? [file.name, file.size, file.lastModified] : null]);
  if (!attempts[key] || attempts[key].sig !== sig) attempts[key] = { sig, id: newId() };

  sending.add(key); btn.disabled = true; btn.setAttribute('aria-busy', 'true'); if (input) input.disabled = true;
  let slow = 0;
  try {
    let photo = null;
    if (file){ setProgress(key, 'prep', 'Getting your photo ready…'); photo = await prepPhoto(file); }
    const sendText = photo ? `Uploading your photo (${mb(photo.size)}). Please keep this page open.` : 'Saving…';
    setProgress(key, 'send', sendText);
    if (photo) slow = setTimeout(() => setProgress(key, 'send', 'Still uploading. On a slow connection this can take a minute or two. Please keep this page open.'), 15000);
    const body = { token: S.token, type: F.type, by, fields, photo, submissionId: attempts[key].id };
    let res;
    try { res = await api('post', body, { timeout: photo ? PHOTO.timeout : 60000 }); }
    catch (err) {
      if (err.code === 'timeout') throw userErr(POST_SLOW);
      if (err.code !== 'network') throw err;
      setProgress(key, 'send', 'The connection dropped. Trying once more…');   // safe: same submission id
      await new Promise(r => setTimeout(r, 3000));
      res = await api('post', body, { timeout: photo ? PHOTO.timeout : 60000 });
    }
    if (res.ok || res.error === 'duplicate'){
      Object.values(F.map).flat().forEach(id => $('#' + id).value = '');
      if (input){ input.value = ''; showPick(input); }
      delete attempts[key];
      setProgress(key, 'done');
      say(msg, res.ok ? (photo ? 'Shared. Thank you. Your photo is in the list now.' : 'Shared. Thank you.') : res.message, true);
      setTimeout(() => { if (!sending.has(key)) progressFor(key).hidden = true; }, 2500);
      loadFamily(true);
    } else {
      setProgress(key, 'off');
      say(msg, res.message || 'That did not save. Please try again.', false);
    }
  } catch (err) {
    setProgress(key, 'off');
    say(msg, err.user ? err.message : failText(err), false);
  } finally {
    clearTimeout(slow);
    sending.delete(key); btn.disabled = false; btn.removeAttribute('aria-busy'); if (input) input.disabled = false;
  }
}));

/* ---------- loading ---------- */
async function loadInfo(){
  if (EMB){ S.info = { ...S.info, ...(EMB.info || {}) }; renderInfo(); return; }
  if (!API) return;
  try { const res = await fetch(API + '?action=info'); const d = await res.json(); if (d.ok){
    S.info = { ...S.info, ...d.info }; renderInfo(); fillGateContact(); renderGates(); renderBranches();
    /* Registered without the family code: this device has the household's private token but no code. Open registration lets it in. */
    if (S.info.openRegistration && !S.code && S.token && !S.mine && !S.mineLoading) loadMine();
  } } catch (e) {}
}
async function loadFamily(quiet){
  if (EMB){
    S.family = EMB.family; renderGates(); renderFamily();
    return;
  }
  if (!S.code){ renderGates(); return; }
  if (!API){ renderGates(); setBanner(); return; }
  S.loadingFamily = !S.family; if (S.loadingFamily) renderGates();
  try {
    const d = await api('family', {});
    if (d.ok){ if (S.familyErr) setBanner(); S.family = d; S.codeBad = false; S.familyErr = ''; S.familyTries = 0; store.set('lr-code', S.code); }
    else if (d.error === 'code'){ S.family = null; S.familyErr = ''; store.set('lr-code', null); }
    else S.familyErr = 'server';   // busy, or a problem on the server: not a wrong code
  } catch (e) { S.familyErr = 'net'; if (!quiet) setBanner('We could not reach the reunion server just now. Some sections will appear when the connection returns.'); }
  S.loadingFamily = false;
  renderGates(); renderFamily();
  /* Two quiet tries a few seconds apart cover a blip; after that the gate offers "Try again". */
  if (S.familyErr && !S.family){
    S.familyTries = (S.familyTries || 0) + 1;
    if (S.familyTries < 3) setTimeout(() => { if (!S.family && !S.loadingFamily) loadFamily(true); }, 5000 * S.familyTries);
  }
  const mine = (S.family && S.token && !S.mine) ? loadMine() : null;   // awaited by callers that need the household (openByCodes)
  if (!mine && S.mineLoading){ S.mineLoading = false; renderMe(); }
  if (S.family && live('family')) loadTree(quiet);
  return mine;
}
async function loadTree(quiet){
  if (LINKMODE || !API) return;
  try {
    const d = await api('tree', {});
    if (d.ok) S.treeData = d;
  } catch (e) { if (!quiet) setBanner('We could not reach the reunion server just now. The tree will appear when the connection returns.'); }
  if (S.treeData && window.LRTree){ const sig = (S.treeData.tree || []).length + ':' + JSON.stringify((S.treeData.tree || []).slice(-1)); if (sig !== S.treeSig){ S.treeSig = sig; LRTree.load(S.treeData.tree || [], S.treeData.treeNotes || []); } }
}
async function loadMine(){
  S.mineLoading = true; renderMe();
  try {
    const d = await api('mine', { token: S.token });
    if (d.ok){ S.mine = d.mine; S.tokenBad = false; fillReg(S.mine.reg); renderFamily(); }
    else if (d.error === 'token'){ S.token = ''; S.tokenBad = S.tokenTyped; store.set('lr-token', null); }
  } catch (e) {}
  S.mineLoading = false;
  renderMe();
}
function setBanner(text){
  const b = $('#accessBanner');
  if (LINKMODE){ b.hidden = !!LINK; if (!LINK) b.innerHTML = '<b>Almost ready.</b> Registration opens very soon.'; return; }
  if (!API){ b.hidden = false; b.innerHTML = '<b>Almost ready.</b> Registration opens as soon as the committee connects this site to its spreadsheet.'; return; }
  b.hidden = !text; if (text) b.textContent = text;
}

/* ---------- photos beta gate ---------- */
function renderPhotosGate(){
  const gate = $('#photosBetaGate');
  if (!gate) return;
  if (!PHOTOS_ENABLED){
    gate.hidden = false;
    $$('[data-view="photos"] .adder').forEach(el => el.hidden = true);
  } else {
    gate.hidden = true;
    $$('[data-view="photos"] .adder').forEach(el => el.hidden = !hasFamily());
  }
}

/* ---------- boot ---------- */
setLook(LOOKS.includes(store.get('lr-look')) ? store.get('lr-look') : 'sequoia');
setMode(store.get('lr-theme') || 'auto');
if (LINKMODE) $('#meEmpty').innerHTML = '<h3 style="font:400 1.5rem var(--display)">Coming soon</h3><p class="hint">Checking your registration and reporting payments will open here on the full website. Until then, the committee will email you about fees and payment.</p><p class="hint" style="margin-top:14px">Not registered yet? <a href="#register">Register your household</a>.</p>';
S.mineLoading = !LINKMODE && !!(API && S.code && S.token);   // a remembered household: show "opening" until it arrives or fails
applySections(); renderAttendees(); renderInfo(); renderMe(); renderFamily(); renderGates(); route(); setBanner(); renderPhotosGate(); renderUploadFields();
addEventListener('online', () => { if (!S.family && S.code && !S.codeBad && !S.loadingFamily){ S.familyTries = 0; loadFamily(true); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden && currentView === 'home') drawRings(false); });
addEventListener('lr-refresh', () => { loadFamily(true); if (S.token) loadMine(); });
loadInfo(); loadFamily();
})();
