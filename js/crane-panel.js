// Panel de la simulación 3D: conecta el controlador de comandos con js/crane-sim SOLO en modo local.
// - Visible únicamente con "Modo local" activo; en modo real el panel se oculta y no recibe nada.
// - Three.js se carga de forma diferida (import dinámico) la primera vez que se muestra el panel.
// - No envía nada a la red: solo escucha eventos del controlador (mismo flujo que la consola).

/**
 * @param {object} o
 * @param {{on:Function, getState:Function}} o.controller  controlador de command-controller.js
 * @param {object} o.STATES                                estados del controlador
 * @param {(msg:string, nivel?:string)=>void} o.log        consola de la app
 */
export function createCranePanel({ controller, STATES, log }) {
  const $ = (id) => document.getElementById(id);
  const panel = $('panel-grua');
  const colCamara = $('col-camara');
  const view = $('grua-vista');
  const aviso = $('grua-aviso');
  const botones = { caja: $('btn-grua-caja'), vista: $('btn-grua-vista'), reiniciar: $('btn-grua-reiniciar') };
  const debug = new URLSearchParams(location.search).has('debug-grua');
  const tema = () => (document.documentElement.getAttribute('data-bs-theme') === 'light' ? 'light' : 'dark');

  let sim = null;
  let cargando = null;
  let visible = false;

  function cargar() {
    if (sim) return Promise.resolve(sim);
    cargando ??= import('./crane-sim/index.js')
      .then(({ createCraneSim }) => {
        sim = createCraneSim(view, { theme: tema() });
        view.dataset.listo = 'true';
        Object.values(botones).forEach((b) => { b.disabled = false; });
        sim.on((e) => {
          if (e.type === 'limit') log(`Simulación: ${e.message}.`, 'warn');
          else if (e.type === 'grab') log(`Simulación: el cucharón recogió ${e.what === 'caja' ? 'una caja' : 'tierra'}.`, 'info');
          else if (e.type === 'release') log(`Simulación: el cucharón dejó ${e.what === 'caja' ? 'la caja' : 'la tierra'} en el piso.`, 'info');
        });
        sincronizar();
        sim.setVisible(visible);
        if (debug) window.craneSim = sim; // solo con ?debug-grua (pruebas manuales desde la consola)
        log('Simulación 3D lista (Three.js).', 'ok');
        return sim;
      })
      .catch((error) => {
        cargando = null;
        aviso.textContent = 'No se pudo cargar la simulación 3D (¿sin conexión al CDN o sin WebGL?).';
        log(`Simulación 3D no disponible: ${error?.message ?? error}`, 'err');
        return null;
      });
    return cargando;
  }

  /** Aplica el estado actual del controlador (útil al cargar tarde o al volver a mostrar). */
  function sincronizar() {
    if (!sim) return;
    const { mode, activeSymbol } = controller.getState();
    sim.setActive(mode === STATES.LOCAL && visible ? activeSymbol : null);
  }

  function mostrar(on) {
    visible = Boolean(on);
    panel.hidden = !visible;
    colCamara.classList.toggle('col-lg-7', visible);
    colCamara.classList.toggle('col-lg-12', !visible);
    if (visible) cargar().then(() => { sim?.setVisible(true); sincronizar(); });
    else sim?.setVisible(false);
  }

  controller.on((e) => {
    if (!sim || !visible) return;
    if (e.type === 'state') {
      // Movimiento sostenido aceptado por el canal local → la excavadora se mueve; null → se detiene.
      sim.setActive(e.mode === STATES.LOCAL ? e.activeSymbol : null);
    } else if (e.type === 'response' && e.ok && e.symbol === 'LUZ' && controller.getState().mode === STATES.LOCAL) {
      sim.toggleLight();
    }
  });

  botones.caja.addEventListener('click', () => sim?.addBox());
  botones.vista.addEventListener('click', () => sim?.resetView());
  botones.reiniciar.addEventListener('click', () => { sim?.resetScene(); sincronizar(); });

  new MutationObserver(() => sim?.setTheme(tema()))
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-bs-theme'] });

  return { mostrar, get sim() { return sim; } };
}
