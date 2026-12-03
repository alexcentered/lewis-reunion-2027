/* Sets the saved theme (auto, light or dark) before the page paints, so it never flashes the other one. */
(function () {
  var t = null;
  try { t = localStorage.getItem('lr-admin-theme'); } catch (e) {}
  if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
})();
