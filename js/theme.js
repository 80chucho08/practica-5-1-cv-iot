// Tema claro/oscuro. Script clásico cargado en <head> (antes de pintar) para evitar parpadeo.
// Preferencia guardada en localStorage (no es dato sensible); sin preferencia se sigue al sistema.
(function () {
  var KEY = 'cv-iot-tema';
  var root = document.documentElement;
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function guardado() {
    try { var v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : null; } catch (e) { return null; }
  }
  function sistema() { return media && !media.matches ? 'light' : 'dark'; }

  function aplicar(tema) {
    root.setAttribute('data-bs-theme', tema);
    root.style.colorScheme = tema;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', tema === 'dark' ? '#0b0c10' : '#f2f2f7');
    var btn = document.getElementById('btn-tema');
    if (btn) {
      var oscuro = tema === 'dark';
      btn.setAttribute('aria-checked', String(oscuro));
      btn.setAttribute('aria-label', oscuro ? 'Tema oscuro activo. Cambiar a tema claro' : 'Tema claro activo. Cambiar a tema oscuro');
      btn.title = oscuro ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro';
    }
  }

  aplicar(guardado() || sistema());

  if (media && media.addEventListener) {
    media.addEventListener('change', function () { if (!guardado()) aplicar(sistema()); });
  }

  document.addEventListener('DOMContentLoaded', function () {
    aplicar(root.getAttribute('data-bs-theme'));
    var btn = document.getElementById('btn-tema');
    if (!btn) return;
    btn.addEventListener('click', function () {
      var nuevo = root.getAttribute('data-bs-theme') === 'dark' ? 'light' : 'dark';
      root.classList.add('cambiando-tema');
      aplicar(nuevo);
      try { localStorage.setItem(KEY, nuevo); } catch (e) { /* modo privado */ }
      setTimeout(function () { root.classList.remove('cambiando-tema'); }, 400);
    });
  });
})();
