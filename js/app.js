// Orquestador: une cámara → detector → motor de gestos → controlador → UI.
// Es el único módulo que conoce a todos los demás; ninguno de ellos depende de este.
import {
  CALIBRATION_MS, CONTROL_CONFIG, GESTURE_CONFIG, GESTURE_MAP, HEALTH_INTERVAL_MS, SYMBOLS
} from './config.js';
import { checkSupport, startCamera, stopCamera } from './camera.js';
import { closeHandTracker, detect, handConnections, initHandTracker } from './hand-tracker.js';
import { calibrate, classifyHand, resolveHandedness } from './gesture-engine.js';
import { combineHands, createCommandController, createLocalSender, STATES } from './command-controller.js';
import { checkApi, checkRds } from './api-client.js';
import * as ui from './ui.js';

const { el } = ui;
const ctx2d = el.canvas.getContext('2d');

const app = {
  running: false,
  rafId: 0,
  lastVideoTime: -1,
  lastProcessed: 0,
  frames: 0,
  fpsSince: performance.now(),
  aspect: 16 / 9,
  prev: { Left: null, Right: null },         // gesto previo por mano (histéresis)
  calib: { handednessInverted: false, Left: { tiltOffsetDeg: 0 }, Right: { tiltOffsetDeg: 0 } },
  calibrating: null                         // { until, samples }
};

const localSender = createLocalSender(CONTROL_CONFIG.localLatencyMs);
const controller = createCommandController({ config: CONTROL_CONFIG, symbols: SYMBOLS, sender: localSender });

// ===== Eventos del controlador → UI =====
controller.on((e) => {
  switch (e.type) {
    case 'state':
      ui.setControlState(e.state);
      refreshMovement();
      ui.setValue('v-activo', e.activeSymbol ? SYMBOLS[e.activeSymbol].etiqueta : '—');
      refreshArmButton();
      break;
    case 'stable': {
      const c = e.candidate;
      const txt = c.symbol ? `${SYMBOLS[c.symbol].etiqueta}` : `${c.kind}${c.reason ? ` · ${c.reason}` : ''}`;
      ui.setValue('v-gesto', txt);
      if (c.kind !== 'NEUTRAL') ui.log(`Gesto estable: ${txt}`, ['LOSS', 'AMBIGUOUS', 'CONFLICT'].includes(c.kind) ? 'warn' : 'info');
      break;
    }
    case 'request':
      ui.setValue('v-comando', `${SYMBOLS[e.symbol].etiqueta} (código ${e.codigo})`);
      ui.setValue('v-http', 'pendiente…');
      ui.log(`Solicitud ${e.symbol} · código ${e.codigo}${modeSuffix()}`, 'cmd');
      break;
    case 'response':
      if (e.ok) {
        ui.setValue('v-http', describeResponse(e.response));
        ui.log(`Aceptado ${e.symbol}: ${describeResponse(e.response)}`, 'ok');
      } else {
        ui.setValue('v-http', `Error: ${e.error?.message ?? e.error}`);
        ui.log(`Rechazado ${e.symbol}: ${e.error?.message ?? e.error}`, 'err');
      }
      break;
    case 'ignored':
      ui.log(`Ignorado ${e.symbol}: ${e.reason}`, 'warn');
      break;
    case 'stop':
      ui.setValue('v-comando', `${SYMBOLS.DETENER.etiqueta} · ${e.reason}`);
      ui.log(`DETENER (${e.reason})${e.sent ? modeSuffix() : ` · ${e.detail}`}`, e.sent ? 'cmd' : 'warn');
      break;
    case 'stop-response':
      ui.setValue('v-http', `DETENER: ${describeResponse(e.response)}`);
      ui.log(`DETENER aceptado: ${describeResponse(e.response)}`, 'ok');
      break;
    case 'error':
      ui.log(e.reason, 'err');
      break;
    default:
  }
});

function modeSuffix() { return controller.getState().mode === STATES.LOCAL ? ' · simulado (sin red)' : ''; }
function describeResponse(r) {
  if (!r) return '—';
  if (r.simulated) return 'SIM · simulado localmente (no se llamó a la API)';
  return `HTTP ${r.status}${r.estado ? ` · ${r.estado}` : ''}`;
}

// ===== Habilitar envío =====
function refreshArmButton() {
  const { mode } = controller.getState();
  const armed = mode === STATES.LOCAL || mode === STATES.ARMADO;
  if (el.chkLocal.checked) {
    ui.setArmButton({ armed, enabled: true, reason: 'Modo local: el envío se simula sin red.' });
  } else {
    // Envío real: requiere API y WSS conectados (fase 7). No se habilita control real sin ellos.
    ui.setArmButton({ armed, enabled: false, reason: 'Envío real pendiente: requiere API y WSS conectados (fase 7).' });
  }
}

el.btnArm.addEventListener('click', () => {
  const { mode } = controller.getState();
  if (mode === STATES.LOCAL || mode === STATES.ARMADO) {
    controller.disarm('envío deshabilitado por el usuario');
    return;
  }
  if (!el.chkLocal.checked) { ui.log('El envío real aún no está disponible (fase 7).', 'warn'); return; }
  if (!app.running) { ui.log('Inicia la cámara antes de habilitar el envío.', 'warn'); return; }
  controller.start(STATES.LOCAL, localSender);
  ui.log('Envío habilitado en modo LOCAL. Muestra ambas manos en neutral para desenclavar.', 'ok');
});

el.chkLocal.addEventListener('change', () => {
  // Cambiar de fuente/modo siempre desarma (y detiene si había algo activo).
  if (controller.getState().mode !== STATES.DESARMADO) controller.disarm('cambio de modo');
  ui.log(el.chkLocal.checked ? 'Modo local activado.' : 'Modo local desactivado: envío real pendiente (fase 7).', 'info');
  refreshArmButton();
});

// ===== DETENER: botón y tecla Escape (prioridad inmediata) =====
function detener(origen) {
  controller.stop(origen);
}
el.btnStop.addEventListener('click', () => detener('botón DETENER'));
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') { ev.preventDefault(); detener('tecla Escape'); }
});

// ===== Cámara =====
el.btnCamStart.addEventListener('click', iniciarCamara);
el.btnCamStop.addEventListener('click', () => cerrarCamara('cámara cerrada por el usuario'));
el.chkMirror.addEventListener('change', () => ui.setMirror(el.chkMirror.checked));

async function iniciarCamara() {
  const support = checkSupport();
  if (!support.ok) { ui.setIndicator('camara', 'err', 'No compatible'); ui.log(support.reason, 'err'); return; }
  el.btnCamStart.disabled = true;
  try {
    ui.setIndicator('modelo', 'warn', 'Cargando…');
    const { delegate } = await initHandTracker((msg) => ui.log(msg));
    ui.setIndicator('modelo', 'ok', `Listo (${delegate})`);
    ui.log(`Hand Landmarker listo · modo VIDEO · 2 manos · ${delegate}`, 'ok');
  } catch (error) {
    ui.setIndicator('modelo', 'err', 'Error');
    ui.log(error.message, 'err');
    el.btnCamStart.disabled = false;
    return;
  }
  try {
    ui.setIndicator('camara', 'warn', 'Solicitando…');
    const cam = await startCamera(el.video);
    el.canvas.width = cam.width; el.canvas.height = cam.height;
    app.aspect = cam.width / cam.height;
    ui.setStageAspect(cam.width, cam.height);
    ui.setIndicator('camara', 'ok', `${cam.width}×${cam.height}`);
    ui.log(`Cámara activa: ${cam.label} · ${cam.width}×${cam.height}`, 'ok');
  } catch (error) {
    ui.setIndicator('camara', 'err', 'Error');
    ui.log(error.message, 'err');
    el.btnCamStart.disabled = false;
    return;
  }
  app.running = true;
  app.lastVideoTime = -1;
  app.lastProcessed = performance.now();
  ui.setCameraButtons(true);
  app.rafId = requestAnimationFrame(loop);
}

function cerrarCamara(reason) {
  if (!app.running && !el.video.srcObject) return;
  app.running = false;
  cancelAnimationFrame(app.rafId);
  stopCamera(el.video);
  ctx2d.clearRect(0, 0, el.canvas.width, el.canvas.height);
  app.calibrating = null;
  app.prev = { Left: null, Right: null };
  ui.setCameraButtons(false);
  ui.setIndicator('camara', 'off', 'Apagada');
  ui.setHand('Left', null); ui.setHand('Right', null);
  el.fps.textContent = '— fps';
  if (controller.getState().mode !== STATES.DESARMADO) controller.disarm(reason);
  refreshMovement();
  ui.log(reason, 'info');
}

// ===== Ciclo de detección =====
function loop() {
  if (!app.running) return;
  const video = el.video;
  // Solo fotogramas nuevos: evita inferencias duplicadas sobre la misma imagen.
  if (video.readyState >= 2 && video.currentTime !== app.lastVideoTime) {
    app.lastVideoTime = video.currentTime;
    const now = performance.now();
    let hands = [];
    try { hands = detect(video, now); } catch (error) { ui.log(`Fallo de inferencia: ${error.message}`, 'err'); }
    procesar(hands, now);
    app.lastProcessed = now;
    app.frames += 1;
    if (now - app.fpsSince >= 1000) {
      el.fps.textContent = `${Math.round((app.frames * 1000) / (now - app.fpsSince))} fps`;
      app.frames = 0; app.fpsSince = now;
    }
  }
  app.rafId = requestAnimationFrame(loop);
}

function procesar(rawHands, now) {
  if (app.calibrating) {
    app.calibrating.samples.push({ hands: rawHands.map((h) => ({ label: h.label, landmarks: h.landmarks })) });
    if (now >= app.calibrating.until) terminarCalibracion();
  }

  const byHand = { Left: null, Right: null };
  const drawn = [];
  let duplicated = false;
  for (const h of rawHands) {
    const hand = resolveHandedness(h.label, app.calib.handednessInverted);
    const result = hand
      ? classifyHand(h.landmarks, hand, GESTURE_CONFIG, { aspect: app.aspect, tiltOffsetDeg: app.calib[hand].tiltOffsetDeg, prev: app.prev[hand] })
      : null;
    drawn.push({ hand, landmarks: h.landmarks, gesture: result?.gesture });
    if (!hand) continue;
    if (byHand[hand]) duplicated = true;
    byHand[hand] = { result, label: h.label, score: h.score };
  }
  for (const hand of ['Left', 'Right']) {
    app.prev[hand] = byHand[hand]?.result.gesture ?? null;
    ui.setHand(hand, byHand[hand]);
  }
  ui.drawHands(ctx2d, drawn, { mirror: el.chkMirror.checked, connections: handConnections(), showIndices: el.chkIndices.checked });

  let candidate;
  if (duplicated) {
    candidate = { kind: 'AMBIGUOUS', reason: 'lateralidad duplicada', key: 'AMBIGUOUS:dup' };
  } else {
    candidate = combineHands({ Left: byHand.Left?.result ?? null, Right: byHand.Right?.result ?? null }, GESTURE_MAP, SYMBOLS);
  }
  if (!app.calibrating) controller.update(candidate, now); // calibrando no se interpretan comandos
  refreshMovement(now);
}

function refreshMovement(now = performance.now()) {
  ui.setMovement(ui.describeMovement({
    st: controller.getState(), now, stableMs: CONTROL_CONFIG.stableMs,
    cameraOn: app.running, calibrating: app.calibrating !== null
  }));
}

// Vigilante local: si el ciclo se congela (pestaña en segundo plano, CPU saturada) se trata como pérdida.
setInterval(() => {
  if (!app.running) return;
  const now = performance.now();
  if (now - app.lastProcessed > CONTROL_CONFIG.lossMs) {
    controller.update({ kind: 'LOSS', reason: 'sin fotogramas procesados', key: 'LOSS:stall' }, now);
    refreshMovement(now);
  }
}, 100);

// ===== Calibración =====
el.btnCalibrate.addEventListener('click', () => {
  if (!app.running) return;
  if (controller.getState().mode !== STATES.DESARMADO) controller.disarm('calibración');
  app.calibrating = { until: performance.now() + CALIBRATION_MS, samples: [] };
  el.btnCalibrate.disabled = true;
  ui.log(`Calibrando ${CALIBRATION_MS / 1000} s: ambas manos abiertas, verticales y sin cruzar…`, 'warn');
});

function terminarCalibracion() {
  const { samples } = app.calibrating;
  app.calibrating = null;
  el.btnCalibrate.disabled = !app.running;
  const res = calibrate(samples, app.aspect);
  if (!res.ok) { ui.log(`Calibración fallida: ${res.reason}.`, 'err'); return; }
  const limite = GESTURE_CONFIG.maxCalibrationOffsetDeg;
  if (Math.abs(res.Left.tiltOffsetDeg) > limite || Math.abs(res.Right.tiltOffsetDeg) > limite) {
    ui.log(`Calibración rechazada: inclinación neutral mayor a ${limite}° (izq ${res.Left.tiltOffsetDeg.toFixed(0)}°, der ${res.Right.tiltOffsetDeg.toFixed(0)}°). Endereza las manos.`, 'err');
    return;
  }
  app.calib = { handednessInverted: res.handednessInverted, Left: res.Left, Right: res.Right };
  app.prev = { Left: null, Right: null };
  ui.log(
    `Calibración OK · neutral izq ${res.Left.tiltOffsetDeg.toFixed(1)}°, der ${res.Right.tiltOffsetDeg.toFixed(1)}° · ` +
    `lateralidad ${res.handednessInverted ? 'INVERTIDA (corregida)' : 'directa'} (acuerdo ${(res.agreement * 100).toFixed(0)} %)`, 'ok'
  );
}

// ===== Página oculta / cierre: desarmar (no se confía en el cierre de página para detener hardware) =====
document.addEventListener('visibilitychange', () => {
  if (document.hidden && controller.getState().mode !== STATES.DESARMADO) controller.disarm('página oculta');
});
window.addEventListener('pagehide', () => {
  cerrarCamara('página cerrada');
  closeHandTracker();
});

// ===== Indicadores reales de API y RDS (GET públicos; sin credenciales) =====
async function revisarSalud() {
  try {
    const api = await checkApi();
    ui.setIndicator('api', 'ok', `En línea (HTTP ${api.status})`);
  } catch (error) {
    ui.setIndicator('api', 'err', error.kind === 'http' ? `HTTP ${error.status}` : 'Sin conexión');
    ui.setIndicator('rds', 'off', 'Sin verificar');
    return;
  }
  try {
    await checkRds();
    ui.setIndicator('rds', 'ok', 'Conectada');
  } catch (error) {
    ui.setIndicator('rds', 'err', error.status ? `Falla (HTTP ${error.status})` : 'Sin verificar');
  }
}

// ===== Arranque =====
ui.renderLegend();
ui.renderCredits();
ui.setMirror(el.chkMirror.checked);
ui.setHand('Left', null); ui.setHand('Right', null);
ui.setControlState(STATES.DESARMADO);
ui.setIndicator('wss', 'off', 'Sin conectar (fase 7)');
refreshArmButton();
el.btnClear.addEventListener('click', ui.clearLog);
ui.log('Aplicación lista. Estado inicial: DESARMADO, modo local.', 'info');
revisarSalud();
setInterval(revisarSalud, HEALTH_INTERVAL_MS);
