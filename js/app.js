// Orquestador: une cámara → detector → motor de gestos → controlador → (REST | simulación) → WSS → UI.
// Es el único módulo que conoce a todos los demás; ninguno de ellos depende de este.
import {
  CALIBRATION_MS, CONTROL_CONFIG, GESTURE_CONFIG, GESTURE_MAP, HEALTH_INTERVAL_MS, RENEW_BEFORE_MS,
  SYMBOLS, VEHICLE_KEY, WS_EVENT_TYPES, WS_RECONNECT, wsUrl
} from './config.js';
import { checkSupport, startCamera, stopCamera } from './camera.js';
import { closeHandTracker, detect, handConnections, initHandTracker } from './hand-tracker.js';
import { calibrate, classifyHand, resolveHandedness } from './gesture-engine.js';
import { combineHands, createCommandController, createLocalSender, STATES } from './command-controller.js';
import { createRestSender, mapSymbolsToCatalog } from './command-adapter.js';
import * as api from './api-client.js';
import { createWsClient, WS_STATUS } from './ws-client.js';
import * as ui from './ui.js';
import { createCranePanel } from './crane-panel.js';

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
  calibrating: null,                         // { until, samples }
  // ===== Conexión AWS =====
  session: null,                             // { token, expiraEn, expiraAbsoluto, usuario }
  vehicleId: null,                           // unidad elegida entre las visibles para la cuenta
  renewTimer: 0,
  apiOk: false,
  catalogMap: null,
  wsStatus: WS_STATUS.DESCONECTADO,
  pendingRequest: null,                      // { symbol, at } solicitud en vuelo (para medir latencia)
  requests: new Map(),                       // id_solicitud → { symbol, sentAt, httpAt }
  events: new Map()                          // id_solicitud → { tipo, at } (el evento puede llegar antes que el HTTP)
};

const localSender = createLocalSender(CONTROL_CONFIG.localLatencyMs);
let restSender = null;
const controller = createCommandController({ config: CONTROL_CONFIG, symbols: SYMBOLS, sender: localSender });
// Simulación 3D: solo en modo local (no toca el envío real ni la sesión).
const cranePanel = createCranePanel({ controller, STATES, log: ui.log });

// Un cliente WSS por unidad: al cambiar de unidad se cierra el anterior y se crea otro.
let ws = { close() {}, connect() {}, status: WS_STATUS.DESCONECTADO };
function crearWs(idVehiculo) {
  ws.close();
  ws = createWsClient({
    url: wsUrl(idVehiculo),
    vehicleId: idVehiculo,
    eventTypes: WS_EVENT_TYPES,
    reconnect: WS_RECONNECT,
    getTicket: () => {
      if (!app.session) return Promise.reject(new Error('sin sesión'));
      return api.getWsTicket(app.session.token, idVehiculo);
    },
    onStatus: ({ status, detail }) => {
      app.wsStatus = status;
      const nivel = status === WS_STATUS.CONECTADO ? 'ok' : status === WS_STATUS.CONECTANDO ? 'warn' : status === WS_STATUS.ERROR ? 'err' : 'off';
      const texto = { conectado: 'Conectado', conectando: 'Conectando…', desconectado: 'Desconectado', error: 'Error' }[status];
      ui.setIndicator('wss', nivel, texto);
      if (detail) ui.log(`WSS ${texto.toLowerCase()}: ${detail}`, nivel === 'err' ? 'err' : 'info');
      else if (status === WS_STATUS.CONECTADO) ui.log(`WSS conectado a la unidad ${idVehiculo} (observador).`, 'ok');
      refreshArmButton();
    },
    onClose: ({ code, reason, intentional }) => {
      // Ante pérdida del WSS se desarma: no se puede verificar el evento ni hay receptor sin dispositivo.
      if (!intentional && controller.getState().mode === STATES.ARMADO) {
        controller.fail(`WSS desconectado (cierre ${code}${reason ? ` · ${reason}` : ''})`);
      }
    },
    onEvent: onWsEvent
  });
  return ws;
}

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
      app.pendingRequest = { symbol: e.symbol, at: performance.now() };
      ui.setValue('v-comando', `${SYMBOLS[e.symbol].etiqueta} (código ${e.codigo})`);
      ui.setValue('v-http', 'pendiente…');
      ui.log(`Solicitud ${e.symbol} · código ${e.codigo}${modeSuffix()}`, 'cmd');
      break;
    case 'response':
      if (e.ok) {
        registrarRespuesta(e.symbol, e.response);
        ui.setValue('v-http', describeResponse(e.response));
        ui.log(`Aceptado ${e.symbol}: ${describeResponse(e.response)}${latencia()}`, 'ok');
      } else {
        ui.setValue('v-http', `Error: ${e.error?.message ?? e.error}`);
        ui.log(`Rechazado ${e.symbol}: ${e.error?.message ?? e.error}`, 'err');
      }
      app.pendingRequest = null;
      break;
    case 'ignored':
      ui.log(`Ignorado ${e.symbol}: ${e.reason}`, 'warn');
      break;
    case 'stop':
      if (e.sent) app.pendingRequest = { symbol: 'DETENER', at: performance.now() };
      ui.setValue('v-comando', `${SYMBOLS.DETENER.etiqueta} · ${e.reason}`);
      ui.log(`DETENER (${e.reason})${e.sent ? modeSuffix() : ` · ${e.detail}`}`, e.sent ? 'cmd' : 'warn');
      break;
    case 'stop-response':
      registrarRespuesta('DETENER', e.response);
      ui.setValue('v-http', `DETENER: ${describeResponse(e.response)}`);
      ui.log(`DETENER aceptado: ${describeResponse(e.response)}${latencia()}`, 'ok');
      app.pendingRequest = null;
      break;
    case 'error':
      ui.log(e.reason, 'err');
      break;
    default:
  }
});

function modeSuffix() { return controller.getState().mode === STATES.LOCAL ? ' · simulado (sin red)' : ''; }
function latencia() { return app.pendingRequest ? ` · ${Math.round(performance.now() - app.pendingRequest.at)} ms` : ''; }
function describeResponse(r) {
  if (!r) return '—';
  if (r.simulated) return 'SIM · simulado localmente (no se llamó a la API)';
  return `HTTP ${r.status} · ${r.estado}${r.id_solicitud ? ` · id …${r.id_solicitud.slice(-6)}` : ''}`;
}

// ===== Correlación solicitud REST ↔ evento WSS (por id_solicitud) =====
function registrarRespuesta(symbol, r) {
  if (!r?.id_solicitud) return;
  const sentAt = app.pendingRequest?.at ?? performance.now();
  app.requests.set(r.id_solicitud, { symbol, sentAt, httpAt: performance.now() });
  const previo = app.events.get(r.id_solicitud);
  if (previo) ui.log(`Correlación: ${symbol} · evento ${previo.tipo} llegó ${Math.round(previo.at - sentAt)} ms tras la solicitud (antes que la respuesta HTTP).`, 'ok');
  recortar(app.requests);
}

function recortar(map) { while (map.size > 50) map.delete(map.keys().next().value); }

function onWsEvent(evt) {
  const now = performance.now();
  const hora = new Date().toLocaleTimeString('es-MX', { hour12: false });
  const partes = [evt.tipo];
  if (evt.comando) partes.push(String(evt.comando));
  if (Number.isInteger(evt.codigo)) partes.push(`código ${evt.codigo}`);
  if (evt.estado && typeof evt.estado === 'string') partes.push(evt.estado);
  if (evt.tipo === 'dispositivo_estado') partes.push(evt.conectado ? 'ESP conectado' : 'ESP desconectado');
  if (typeof evt.id_solicitud === 'string') partes.push(`id …${evt.id_solicitud.slice(-6)}`);
  const texto = partes.join(' · ');
  ui.setValue('v-evento', `${texto} · ${hora}`);
  ui.log(`Evento WSS: ${texto}`, 'info');

  if (typeof evt.id_solicitud === 'string') {
    app.events.set(evt.id_solicitud, { tipo: evt.tipo, at: now });
    recortar(app.events);
    const req = app.requests.get(evt.id_solicitud);
    if (req) ui.log(`Correlación: ${req.symbol} · ${evt.tipo} a ${Math.round(now - req.sentAt)} ms de la solicitud (evento ≠ ejecución física).`, 'ok');
  }
  if (evt.tipo === 'error') ui.log(`El backend reportó un error por WSS: ${String(evt.mensaje ?? '')}`, 'err');
}

// ===== Habilitar envío =====
function realReady() {
  if (!app.session) return 'Inicia sesión para habilitar el envío real.';
  if (!app.vehicleId) return 'Elige una unidad.';
  if (!app.apiOk) return 'La API no responde.';
  if (!app.catalogMap) return 'El catálogo real aún no está cargado.';
  if (app.wsStatus !== WS_STATUS.CONECTADO) return 'El WSS debe estar conectado (sin él no hay evento verificable).';
  return '';
}

function refreshArmButton() {
  const { mode } = controller.getState();
  const armed = mode === STATES.LOCAL || mode === STATES.ARMADO;
  if (el.chkLocal.checked) {
    ui.setArmButton({ armed, enabled: true, reason: 'Modo local: el envío se simula sin red.' });
  } else {
    const motivo = realReady();
    ui.setArmButton({ armed, enabled: !motivo, reason: motivo || 'Envío REAL a la API de AWS.' });
  }
}

el.btnArm.addEventListener('click', () => {
  const { mode } = controller.getState();
  if (mode === STATES.LOCAL || mode === STATES.ARMADO) {
    controller.disarm('envío deshabilitado por el usuario');
    return;
  }
  if (!app.running) { ui.log('Inicia la cámara antes de habilitar el envío.', 'warn'); return; }
  if (el.chkLocal.checked) {
    controller.start(STATES.LOCAL, localSender);
    ui.log('Envío habilitado en modo LOCAL. Muestra ambas manos en neutral para desenclavar.', 'ok');
    return;
  }
  const motivo = realReady();
  if (motivo) { ui.log(motivo, 'warn'); return; }
  controller.start(STATES.ARMADO, restSender);
  ui.log(`Envío REAL habilitado a la unidad ${app.vehicleId}. Muestra ambas manos en neutral para desenclavar.`, 'warn');
});

el.chkLocal.addEventListener('change', () => {
  // Cambiar de fuente/modo siempre desarma (y detiene si había algo activo).
  if (controller.getState().mode !== STATES.DESARMADO) controller.disarm('cambio de modo');
  cranePanel.mostrar(el.chkLocal.checked);
  ui.log(el.chkLocal.checked ? 'Modo local activado (simulación).' : 'Modo local desactivado: el envío será REAL al habilitarlo.', el.chkLocal.checked ? 'info' : 'warn');
  refreshArmButton();
});

// ===== DETENER: botón y tecla Escape (prioridad inmediata) =====
async function detener(origen) {
  const { mode } = controller.getState();
  if (mode === STATES.LOCAL || mode === STATES.ARMADO) { controller.stop(origen); return; }
  // Desarmado o en ERROR: si hay sesión, se intenta DETENER real igualmente (seguridad).
  if (app.session && !el.chkLocal.checked) {
    ui.log(`DETENER (${origen}) directo a la API (control ${mode}).`, 'cmd');
    try {
      if (!app.vehicleId) throw new Error('no hay unidad elegida');
      const r = await api.stopVehicle(app.session.token, app.vehicleId);
      ui.setValue('v-http', `DETENER: ${describeResponse(r)}`);
      app.pendingRequest = null;
      registrarRespuesta('DETENER', r);
      ui.log(`DETENER aceptado: ${describeResponse(r)}`, 'ok');
    } catch (error) {
      ui.log(`DETENER no confirmado: ${error.message}. No se puede afirmar que el vehículo se detuvo.`, 'err');
    }
    return;
  }
  controller.stop(origen);
}
el.btnStop.addEventListener('click', () => detener('botón DETENER'));
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') { ev.preventDefault(); detener('tecla Escape'); }
});

// ===== Sesión =====
const loginForm = document.getElementById('form-login');
const sesionActiva = document.getElementById('sesion-activa');

loginForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const email = document.getElementById('login-email');
  const password = document.getElementById('login-password');
  const btn = document.getElementById('btn-login');
  btn.disabled = true;
  try {
    const s = await api.login(email.value, password.value);
    password.value = '';
    iniciarSesion(s);
    ui.log(`Sesión iniciada: ${s.usuario.nombre} (${s.usuario.rol}).`, 'ok');
  } catch (error) {
    password.value = '';
    ui.log(`No se pudo iniciar sesión: ${error.message}`, 'err');
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('btn-logout').addEventListener('click', () => cerrarSesion('sesión cerrada por el usuario', true));
document.getElementById('btn-wss').addEventListener('click', () => { if (app.session && app.vehicleId) ws.connect(); });
document.getElementById('btn-wss-caida').addEventListener('click', () => {
  ui.log('Prueba D: simulando caída del WSS…', 'warn');
  if (!ws.simulateDrop?.()) ui.log('No hay WSS abierto que cerrar.', 'warn');
});
const selUnidad = document.getElementById('sel-unidad');
selUnidad.addEventListener('change', () => elegirUnidad(Number(selUnidad.value)));

function iniciarSesion(s) {
  app.session = s;
  api.sessionStore.save(s);
  loginForm.hidden = true;
  sesionActiva.hidden = false;
  ui.setValue('sesion-usuario', `${s.usuario.nombre} · ${s.usuario.rol}`);
  programarRenovacion();
  cargarUnidades();
}

async function cargarUnidades() {
  try {
    const unidades = await api.listVehicles(app.session.token, app.session.usuario.rol);
    if (unidades.length === 0) {
      selUnidad.replaceChildren(new Option('Sin unidades asignadas', ''));
      selUnidad.disabled = true;
      ui.log('La cuenta no tiene unidades asignadas: la API responde 404 para unidades ajenas. Usa una cuenta con unidad o la de admin.', 'err');
      return;
    }
    selUnidad.disabled = false;
    selUnidad.replaceChildren(...unidades.map((u) => {
      const esp = u.dispositivo_conectado === null ? '' : u.dispositivo_conectado ? ' · ESP conectado' : ' · ESP desconectado';
      return new Option(`#${u.id_vehiculo} · ${u.nombre || 'sin nombre'}${u.tipo_unidad ? ` (${u.tipo_unidad})` : ''}${esp}`, String(u.id_vehiculo));
    }));
    ui.log(`Unidades disponibles para la cuenta: ${unidades.map((u) => `#${u.id_vehiculo}`).join(', ')}`, 'info');
    const guardada = Number(sessionStorage.getItem(VEHICLE_KEY));
    const elegida = unidades.some((u) => u.id_vehiculo === guardada) ? guardada : unidades[0].id_vehiculo;
    selUnidad.value = String(elegida);
    elegirUnidad(elegida);
  } catch (error) {
    ui.log(`No se pudieron consultar las unidades: ${error.message}`, 'err');
    if (error.status === 401) cerrarSesion('La sesión no es válida. Inicia sesión de nuevo.');
  }
}

async function elegirUnidad(id) {
  if (!Number.isInteger(id) || id <= 0 || id === app.vehicleId) return;
  // Cambiar de unidad = cambiar de destino: desarma (con DETENER a la unidad anterior si estaba armado).
  if (controller.getState().mode === STATES.ARMADO) await controller.disarm('cambio de unidad');
  app.vehicleId = id;
  sessionStorage.setItem(VEHICLE_KEY, String(id));
  app.catalogMap = null; restSender = null;
  ui.log(`Unidad seleccionada: #${id}.`, 'info');
  refreshArmButton();
  await cargarCatalogo();
  crearWs(id).connect();
}

async function cerrarSesion(motivo, avisarServidor = false) {
  if (controller.getState().mode === STATES.ARMADO) await controller.disarm(motivo);
  ws.close();
  clearTimeout(app.renewTimer);
  const token = app.session?.token;
  app.session = null; app.catalogMap = null; restSender = null; app.vehicleId = null;
  selUnidad.replaceChildren();
  api.sessionStore.clear();
  loginForm.hidden = false;
  sesionActiva.hidden = true;
  ui.setValue('sesion-catalogo', '—');
  if (avisarServidor && token) { try { await api.logout(token); } catch { /* la sesión vence sola */ } }
  ui.setIndicator('wss', 'off', 'Sin conectar');
  ui.log(motivo, 'info');
  refreshArmButton();
}

function programarRenovacion() {
  clearTimeout(app.renewTimer);
  const espera = Math.max(5000, app.session.expiraEn - Date.now() - RENEW_BEFORE_MS);
  app.renewTimer = setTimeout(async () => {
    try {
      const s = await api.renew(app.session.token);
      app.session = s; api.sessionStore.save(s);
      ui.log('Token renovado.', 'info');
      programarRenovacion();
    } catch (error) {
      cerrarSesion(`La sesión terminó (${error.message}). Inicia sesión de nuevo.`);
    }
  }, espera);
}

async function cargarCatalogo() {
  try {
    const idVehiculo = app.vehicleId;
    const catalogo = await api.getCatalog(app.session.token, idVehiculo);
    if (idVehiculo !== app.vehicleId) return; // cambió la unidad mientras cargaba
    const { map, missing } = mapSymbolsToCatalog(SYMBOLS, catalogo);
    if (Object.keys(map).length === 0) throw new Error('ningún gesto coincide con el catálogo de la unidad');
    app.catalogMap = map;
    restSender = createRestSender({
      execute: (id) => api.executeCommand(app.session.token, idVehiculo, id),
      stop: () => api.stopVehicle(app.session.token, idVehiculo),
      catalogMap: map
    });
    const total = Object.keys(SYMBOLS).length - 1;
    ui.setValue('sesion-catalogo', `${Object.keys(map).length}/${total} gestos mapeados`);
    ui.log(`Catálogo real: ${catalogo.length} comandos de fábrica activos · ${Object.entries(map).map(([s, c]) => `${s}→id ${c.id_comando}`).join(', ')}`, 'ok');
    if (missing.length) ui.log(`Sin comando en el catálogo (gesto deshabilitado): ${missing.join(', ')}`, 'warn');
  } catch (error) {
    app.catalogMap = null;
    ui.setValue('sesion-catalogo', 'error');
    ui.log(`No se pudo cargar el catálogo: ${error.message}`, 'err');
    if (error.status === 401) cerrarSesion('La sesión no es válida. Inicia sesión de nuevo.');
  }
  refreshArmButton();
}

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
  ws.close();
});

// ===== Indicadores reales de API y RDS (GET públicos; sin credenciales) =====
async function revisarSalud() {
  try {
    const r = await api.checkApi();
    app.apiOk = true;
    ui.setIndicator('api', 'ok', `En línea (HTTP ${r.status})`);
  } catch (error) {
    app.apiOk = false;
    ui.setIndicator('api', 'err', error.kind === 'http' ? `HTTP ${error.status}` : 'Sin conexión');
    ui.setIndicator('rds', 'off', 'Sin verificar');
    if (controller.getState().mode === STATES.ARMADO) controller.fail(`API no disponible: ${error.message}`);
    refreshArmButton();
    return;
  }
  try {
    await api.checkRds();
    ui.setIndicator('rds', 'ok', 'Conectada');
  } catch (error) {
    ui.setIndicator('rds', 'err', error.status ? `Falla (HTTP ${error.status})` : 'Sin verificar');
  }
  refreshArmButton();
}

// ===== Arranque =====
ui.renderLegend();
ui.renderCredits();
ui.setMirror(el.chkMirror.checked);
ui.setHand('Left', null); ui.setHand('Right', null);
ui.setControlState(STATES.DESARMADO);
ui.setIndicator('wss', 'off', 'Sin conectar');
refreshArmButton();
cranePanel.mostrar(el.chkLocal.checked);
el.btnClear.addEventListener('click', ui.clearLog);
ui.log('Aplicación lista. Estado inicial: DESARMADO, modo local.', 'info');
revisarSalud().then(() => {
  const guardada = api.sessionStore.load();
  if (guardada) { ui.log('Sesión recuperada de esta pestaña.', 'info'); iniciarSesion(guardada); }
});
setInterval(revisarSalud, HEALTH_INTERVAL_MS);
