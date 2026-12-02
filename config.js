/* Paste the Apps Script web-app URL (ends in /exec) between the quotes. Nothing else here is secret. */
window.LR = {
  /* Which version lewisfamilyroots.com shows: 'v2' (Vincent's version, the main page) or 'v1' (the original site, which
     always stays online at lewisfamilyroots.com/og/). With 'v1', the main address sends visitors on to og/, keeping their
     family code, private link and #place. */
  live: 'v2',
  apiUrl: "https://script.google.com/macros/s/AKfycbxWbuV2mx6wxx8uVqMmty6O1FfD86oX_Qe5o99j3ZjN97NHSLrTrm6HVSdnAdXIaYWOQQ/exec",
  photosEnabled: false,  // Set to true when ready to enable photo uploads
  /* Which tabs are live. Home is always on. Add 'family', 'photos' or 'market' here to turn that tab on;
     remove it to hide the tab, its section and its Home tile again. Remove the whole line to show everything. */
  sections: ['home', 'reunion', 'register', 'me'],
  /* Which founding lines the Register branch list offers. The Our Family cards still show every line in the Branches tab.
     Delete this line to offer every line again. */
  registerLines: ['Lewis']
};

/* vincent-relay preview */
(function(){
  var READS = { info: 1, family: 1, tree: 1, mine: 1, review: 1 };
  var STAGED_AGENDA = true;
  var api = (window.LR || {}).apiUrl || '';
  var real = window.fetch && window.fetch.bind(window);
  if (!real || !api) return;
  function blocked(){
    return Promise.resolve(new Response(JSON.stringify({ ok: false, error: 'preview',
      message: 'This is a preview copy, so nothing is saved here. Use lewisfamilyroots.com to register or report a payment.' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }
  window.fetch = function(input, init){
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    if (url.indexOf(api) !== 0) return real(input, init);
    var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    var action = '';
    if (method === 'GET') { var m = url.match(/[?&]action=([^&#]*)/); action = m ? decodeURIComponent(m[1]) : ''; }
    else { try { action = JSON.parse((init && init.body) || '{}').action || ''; } catch (e) { action = ''; } }
    if (!READS[action]) return blocked();
    /* --agenda staged: the schedule comes from the staged app.js (its built-in agenda), not from the live Sheet's Agenda tab,
       so schedule edits that only the Sheet can make live show here first. */
    if (action === 'info' && STAGED_AGENDA) return real(input, init).then(function(r){
      return r.clone().json().then(function(d){
        if (d && d.info) delete d.info.agenda;
        return new Response(JSON.stringify(d), { status: r.status, headers: { 'Content-Type': 'application/json' } });
      }, function(){ return r; });
    });
    return real(input, init);
  };
  /* The review pages save on the way out with sendBeacon; on the preview that never reaches the Sheet. */
  if (navigator.sendBeacon) { var beacon = navigator.sendBeacon.bind(navigator); navigator.sendBeacon = function(u, d){ return String(u || '').indexOf(api) === 0 ? true : beacon(u, d); }; }
  /* Forms that post straight to the backend (none today) are stopped too. */
  document.addEventListener('submit', function(e){ var a = e.target && e.target.action || ''; if (a.indexOf(api) === 0) e.preventDefault(); }, true);
  function bar(){
    if (document.getElementById('relayPreviewBar')) return;
    var b = document.createElement('div');
    b.id = 'relayPreviewBar';
    b.setAttribute('role', 'note');
    b.style.cssText = 'position:sticky;top:0;z-index:2147483000;display:flex;flex-wrap:wrap;gap:4px 12px;justify-content:center;align-items:center;padding:8px 14px;background:rgba(17,17,17,.88);color:#fff;font:600 13px/1.35 system-ui,-apple-system,Segoe UI,sans-serif;letter-spacing:.01em;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);border-bottom:1px solid rgba(255,255,255,.18)';
    b.innerHTML = '<span>PREVIEW \u00b7 Vincent\u2019s staged changes</span><span style="font-weight:400;opacity:.8">Not the live site. Saving is off. Vincents Dec 2 replies</span>';
    document.body.insertBefore(b, document.body.firstChild);
  }
  if (document.body) bar(); else document.addEventListener('DOMContentLoaded', bar);
})();
