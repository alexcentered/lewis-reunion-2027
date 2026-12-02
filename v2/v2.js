/* v2: the moving parts of Vincent's homepage (from review/sample.html): the ticker, the callouts and bold headings that
   come in as they reach the screen, and the film strip. Each part builds only when it can be seen, and rebuilds when the
   Home view is shown again (it has no width while another view is on). A device set to reduce motion gets everything
   standing still. */

/* The ticker. A date drops off the day after it passes; the countdown leads. Lines are copied until one run is wider than
   the strip, then doubled, and the strip slides left by exactly one run, so it never shows a gap or a jump. */
(function(){
  var box = document.getElementById('ticker'), track = document.getElementById('tkTrack'); if (!box || !track) return;
  var film = box.querySelector('.tk-film'), btn = box.querySelector('.tk-pause');
  var DATES = [
    ['2026-12-15', 'First payment due: it helps secure the venues'],
    ['2027-03-01', 'Second payment due'],
    ['2027-04-30', 'Final payment due'],
    ['2027-06-01', 'Last day to register'],
    ['2027-06-30', 'Last day for the hotel family rate: group code 501'],
    ['2027-07-02', 'Hotel check-in, then the meet-and-greet and swag bag pickup at Clovice and Aunt Dot’s Place'],
    ['2027-07-03', 'Reunion activities, the family photo with every branch, and the semi-formal banquet at the Dante Club'],
    ['2027-07-04', 'Prayer sessions and picnic at Frasier Gardens, with Fourth of July fireworks'],
    ['2027-07-05', 'Farewell breakfast at Tessy’s house, then safe travels home']
  ];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function at(iso){ var p = iso.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function li(when, what, now){
    var el = document.createElement('li'), w = document.createElement('span'), t = document.createElement('span');
    if (now) el.className = 'tk-now';
    w.className = 'tk-when'; w.textContent = when; t.textContent = what;
    el.appendChild(w); el.appendChild(t); return el;
  }
  var today = new Date(); today.setHours(0, 0, 0, 0);
  var days = Math.ceil((at('2027-07-02') - today) / 864e5);
  if (days > 0) track.appendChild(li(days + (days === 1 ? ' day' : ' days'), 'until we gather in Fresno, July 2–5, 2027', true));
  else if (days > -4) track.appendChild(li('Now', 'The reunion is on in Fresno', true));
  track.appendChild(li('Open', 'Registration is open: one form for your whole household', false));
  DATES.forEach(function(d){
    var day = at(d[0]); if (day < today) return;
    track.appendChild(li(MONTHS[day.getMonth()] + ' ' + day.getDate() + (day.getFullYear() !== today.getFullYear() ? ', ' + day.getFullYear() : ''), d[1], false));
  });
  var lines = [].slice.call(track.children), runs = -1, PX_PER_SECOND = 45;
  var calm = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  function copy(el){ var c = el.cloneNode(true); c.setAttribute('aria-hidden', 'true'); return c; }
  function build(){
    if (!film.clientWidth) return;   // the Home view is hidden
    var run = lines.reduce(function(sum, el){ return sum + el.offsetWidth; }, 0);
    var need = calm && calm.matches ? 0 : (run ? Math.ceil(film.clientWidth / run) : 0);
    if (need === runs) return;
    runs = need;
    while (track.children.length > lines.length) track.removeChild(track.lastChild);
    for (var n = 1; n < need * 2; n++) lines.forEach(function(el){ track.appendChild(copy(el)); });
    track.style.animationDuration = need ? (need * run / PX_PER_SECOND) + 's' : '';
    box.classList.toggle('run', need > 0);
  }
  btn.addEventListener('click', function(){
    var stop = !box.classList.contains('paused');
    box.classList.toggle('paused', stop);
    btn.textContent = stop ? 'Play' : 'Pause';
    btn.setAttribute('aria-pressed', String(stop));
  });
  if (calm) { if (calm.addEventListener) calm.addEventListener('change', build); else if (calm.addListener) calm.addListener(build); }
  if (window.ResizeObserver) new ResizeObserver(build).observe(film); else window.addEventListener('resize', build);
  window.addEventListener('hashchange', function(){ setTimeout(build, 0); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function(){ runs = -1; build(); });
  build();
})();

/* Callouts and the bold headings come in once, as they reach the screen. */
(function(){
  var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (calm || !window.IntersectionObserver) return;
  document.documentElement.classList.add('fx');
  var io = new IntersectionObserver(function(es){
    es.forEach(function(e){ if (e.isIntersecting) { e.target.classList.add('seen'); io.unobserve(e.target); } });
  }, { rootMargin: '0px 0px -12% 0px' });
  [].forEach.call(document.querySelectorAll('.v2-home .callout, .v2-home .strong-head'), function(el){ io.observe(el); });
})();

/* The film strip: copies are added until one run of pictures is wider than the strip, the run is doubled, and the strip
   slides left by exactly one run. A square frame takes six seconds to move its own width. Pause stops it, and so do a
   mouse resting on it and the strip being off screen. */
(function(){
  var reel = document.querySelector('.v2-home .reel'); if (!reel) return;
  var film = reel.querySelector('.reel-film'), track = reel.querySelector('.reel-track'), btn = reel.querySelector('.reel-btn');
  var pics = [].slice.call(track.children), runs = 0, SECONDS_PER_PICTURE = 6;
  var calm = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  function copy(li){
    var c = li.cloneNode(true);
    c.setAttribute('aria-hidden', 'true');
    [].forEach.call(c.querySelectorAll('img'), function(i){ i.alt = ''; i.removeAttribute('loading'); });
    return c;
  }
  function build(){
    if (!film.clientWidth) return;   // the Home view is hidden
    var run = pics.reduce(function(sum, li){ return sum + li.offsetWidth; }, 0), square = pics[0].offsetWidth;
    var need = calm && calm.matches ? 0 : (run && square ? Math.ceil(film.clientWidth / run) : 0);
    if (need === runs) return;
    runs = need;
    while (track.children.length > pics.length) track.removeChild(track.lastChild);
    for (var n = 1; n < need * 2; n++) pics.forEach(function(li){ track.appendChild(copy(li)); });
    track.style.animationDuration = need ? (need * run / square * SECONDS_PER_PICTURE) + 's' : '';
    reel.classList.toggle('run', need > 0);
  }
  btn.addEventListener('click', function(){
    var stop = !reel.classList.contains('paused');
    reel.classList.toggle('paused', stop);
    btn.textContent = stop ? 'Play' : 'Pause';
  });
  if (window.IntersectionObserver) new IntersectionObserver(function(es){ reel.classList.toggle('off', !es[0].isIntersecting); }).observe(reel);
  if (calm) { if (calm.addEventListener) calm.addEventListener('change', build); else if (calm.addListener) calm.addListener(build); }
  if (window.ResizeObserver) new ResizeObserver(build).observe(film); else window.addEventListener('resize', build);
  window.addEventListener('hashchange', function(){ setTimeout(build, 0); });
  build();
})();
