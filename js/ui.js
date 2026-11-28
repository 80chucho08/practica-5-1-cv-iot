// Interfaz: SOLO DOM. Todo texto (incluido el remoto) se escribe con textContent, nunca innerHTML.
import { CREDITS, GESTURE_MAP, LOG_MAX_LINES, SYMBOLS } from './config.js';

const $ = (sel) => document.querySelector(sel);

export const el = {
  stage: $('#escenario'), video: $('#video'), canvas: $('#overlay'), fps: $('#fps'),
  btnCamStart: $('#btn-camara-iniciar'), btnCamStop: $('#btn-camara-cerrar'), btnCalibrate: $('#btn-calibrar'),
  chkMirror: $('#chk-espejo'), chkIndices: $('#chk-indices'), chkLocal: $('#chk-local'),
  btnArm: $('#btn-armar'), btnStop: $('#btn-detener'), btnClear: $('#btn-limpiar'),
  state: $('#estado-control'), console: $('#consola')
};

const GESTO_ES = {
  NEUTRAL: 'Neutral (abierta)', TILT_LEFT: 'Inclinada a la izquierda', TILT_RIGHT: 'Inclinada a la derecha',
  POINT_UP: 'Índice arriba', POINT_DOWN: 'Índice abajo', VICTORY: 'V (índice + medio)', PINCH: 'Pinza 4–8',
  FIST: 'Puño', AMBIGUOUS: 'Ambiguo'
};
export const gestureLabel = (g) => GESTO_ES[g] ?? g;

const hora = () => new Date().toLocaleTimeString('es-MX', { hour12: false }) + '.' + String(new Date().getMilliseconds()).padStart(3, '0');

/** Consola acotada con hora. nivel: info | ok | warn | err | cmd */
export function log(message, nivel = 'info') {
  const li = document.createElement('li');
  li.className = `nivel-${nivel}`;
  const t = document.createElement('time');
  t.textContent = hora();
  li.append(t, document.createTextNode(String(message)));
  el.console.append(li);
  while (el.console.children.length > LOG_MAX_LINES) el.console.firstElementChild.remove();
  el.console.scrollTop = el.console.scrollHeight;
}

export function clearLog() { el.console.replaceChildren(); }

/** nivel: ok | warn | err | off */
export function setIndicator(name, nivel, texto) {
  const node = document.querySelector(`[data-ind="${name}"]`);
  if (!node) return;
  node.dataset.nivel = nivel;
  node.textContent = texto;
}

export function setControlState(state) {
  el.state.dataset.state = state;
  el.state.textContent = state;
}

export function setValue(id, texto) {
  const node = document.getElementById(id);
  if (node) node.textContent = texto ?? '—';
}

export function setHand(hand, info) {
  const card = document.getElementById(`mano-${hand}`);
  if (!card) return;
  card.dataset.presente = info ? 'true' : 'false';
  const set = (campo, v) => { card.querySelector(`[data-campo="${campo}"]`).textContent = v; };
  if (!info) { ['gesto', 'inclinacion', 'pinza', 'score', 'lateralidad'].forEach((c) => set(c, '—')); set('gesto', 'Sin seguimiento'); return; }
  const m = info.result.metrics;
  set('gesto', gestureLabel(info.result.gesture));
  set('inclinacion', m ? `${m.tiltDeg.toFixed(0)}°` : '—');
  set('pinza', m && Number.isFinite(m.pinchRatio) ? m.pinchRatio.toFixed(2) : '—');
  set('score', `${Math.round(info.result.heuristicScore * 100)} %`);
  set('lateralidad', `${info.label} ${(info.score * 100).toFixed(0)} %`);
}

export function setCameraButtons(on) {
  el.btnCamStart.disabled = on;
  el.btnCamStop.disabled = !on;
  el.btnCalibrate.disabled = !on;
  el.stage.classList.toggle('activo', on);
}

export function setArmButton({ armed, enabled, reason = '' }) {
  el.btnArm.setAttribute('aria-pressed', String(armed));
  el.btnArm.textContent = armed ? 'Deshabilitar envío' : 'Habilitar envío';
  el.btnArm.disabled = !enabled && !armed;
  el.btnArm.title = reason;
}

export function renderLegend() {
  const body = document.getElementById('leyenda');
  const rows = [];
  for (const [hand, map] of Object.entries(GESTURE_MAP)) {
    for (const [gesture, symbol] of Object.entries(map)) {
      rows.push([hand === 'Left' ? 'Izquierda' : 'Derecha', gestureLabel(gesture), SYMBOLS[symbol].etiqueta, String(SYMBOLS[symbol].codigo)]);
    }
  }
  rows.push(['Ambas', 'Puños', SYMBOLS.DETENER.etiqueta, '0']);
  rows.push(['Ambas', 'Abiertas en neutral', 'Sin comando (detiene el movimiento activo)', '—']);
  body.replaceChildren(...rows.map((cells) => {
    const tr = document.createElement('tr');
    cells.forEach((c) => { const td = document.createElement('td'); td.textContent = c; tr.append(td); });
    return tr;
  }));
}

export function renderCredits() {
  document.getElementById('creditos').textContent =
    `${CREDITS.practica} · ${CREDITS.autor} (${CREDITS.matricula}) · ${CREDITS.anio}`;
}

export function setStageAspect(w, h) {
  if (w > 0 && h > 0) el.stage.style.setProperty('--ar', `${w} / ${h}`);
}

export function setMirror(on) { el.stage.classList.toggle('mirror', on); }

// ===== Etiqueta de movimiento en vivo =====
const MOV_ICON = {
  GRUA_IZQUIERDA: '↺', GRUA_DERECHA: '↻', GRUA_ADELANTE: '↑', GRUA_ATRAS: '↓',
  GARRA_IZQUIERDA: '◀', GARRA_DERECHA: '▶', GARRA_ARRIBA: '▲', GARRA_ABAJO: '▼', LUZ: '✦'
};

/**
 * Traduce el estado del controlador a la etiqueta que se muestra (pura: no toca el DOM).
 * Distingue gesto reconocido, confirmando, enviando y movimiento activo; nunca afirma ejecución física.
 */
export function describeMovement({ st, now, stableMs, cameraOn, calibrating }) {
  const etiqueta = (s) => SYMBOLS[s]?.etiqueta ?? s;
  if (!cameraOn) return { nivel: 'idle', icon: '■', title: 'Sin movimiento', detail: 'Cámara apagada' };
  if (calibrating) return { nivel: 'pending', icon: '…', title: 'Calibrando', detail: 'Ambas manos abiertas, verticales y sin cruzar' };
  const c = st.candidate;
  const armed = st.mode === 'LOCAL' || st.mode === 'ARMADO';
  const sim = st.mode === 'LOCAL';
  if (c?.kind === 'STOP' || st.stopping) return { nivel: 'stop', icon: '■', title: 'DETENER', detail: c?.kind === 'STOP' ? c.reason : 'Enviando DETENER…' };

  const fallo = c && ['LOSS', 'AMBIGUOUS', 'CONFLICT'].includes(c.kind);
  if (st.activeSymbol) {
    const s = st.activeSymbol;
    if (fallo) return { nivel: 'warn', icon: '!', title: etiqueta(s), detail: `${c.reason} · se detendrá` };
    if (c?.kind === 'MOVE' && c.symbol !== s) return { nivel: 'pending', icon: MOV_ICON[c.symbol] ?? '…', title: etiqueta(c.symbol), detail: `Cambiando desde ${etiqueta(s)}…` };
    if (c?.kind === 'NEUTRAL') return { nivel: 'pending', icon: '■', title: etiqueta(s), detail: 'Mano en neutral · deteniendo…' };
    return { nivel: 'active', icon: MOV_ICON[s] ?? '▶', title: etiqueta(s), detail: sim ? 'En curso · simulado (sin red)' : 'Solicitud aceptada por la API · sin confirmación física' };
  }
  if (st.inFlight) return { nivel: 'pending', icon: MOV_ICON[st.inFlight] ?? '…', title: etiqueta(st.inFlight), detail: sim ? 'Simulando envío…' : 'Enviando solicitud…' };

  if (c?.kind === 'MOVE' || c?.kind === 'TOGGLE') {
    const icon = MOV_ICON[c.symbol] ?? '•';
    const title = etiqueta(c.symbol);
    if (now - st.candidateSince < stableMs) return { nivel: 'pending', icon, title, detail: 'Confirmando gesto…' };
    if (!armed) return { nivel: 'pending', icon, title, detail: 'Gesto reconocido · envío deshabilitado' };
    if (st.latched) return { nivel: 'pending', icon, title, detail: 'Muestra ambas manos en neutral para habilitar' };
    if (c.kind === 'TOGGLE') return { nivel: 'toggle', icon, title, detail: sim ? 'Pulso enviado · simulado' : 'Pulso enviado' };
    return { nivel: 'pending', icon, title, detail: 'Esperando turno…' };
  }
  if (fallo) return { nivel: 'warn', icon: '!', title: c.kind === 'CONFLICT' ? 'Conflicto entre manos' : 'Sin movimiento', detail: c.reason };
  if (c?.kind === 'NEUTRAL') return { nivel: 'idle', icon: '■', title: 'Sin movimiento', detail: armed && st.latched ? 'Neutral detectado · listo en un momento' : 'Ambas manos en neutral' };
  return { nivel: 'idle', icon: '■', title: 'Sin movimiento', detail: 'Esperando manos' };
}

let lastMovementKey = '';
/** Actualiza la etiqueta solo si cambió (evita anuncios repetidos del lector de pantalla). */
export function setMovement(m) {
  const key = `${m.nivel}|${m.icon}|${m.title}|${m.detail}`;
  if (key === lastMovementKey) return;
  lastMovementKey = key;
  document.getElementById('movimiento').dataset.nivel = m.nivel;
  document.getElementById('mov-icono').textContent = m.icon;
  document.getElementById('mov-titulo').textContent = m.title;
  document.getElementById('mov-detalle').textContent = m.detail;
}

// ===== Dibujo sobre el canvas =====
const COLORS = { Left: '#38c6f4', Right: '#ffb347', '?': '#cccccc' };
const TIPS = new Set([4, 8, 12, 16, 20]);

/**
 * Dibuja los 21 puntos y conexiones de cada mano. El canvas no se voltea por CSS:
 * si hay espejo se dibuja x' = 1 - x para que el texto quede legible.
 */
export function drawHands(ctx, hands, { mirror, connections, showIndices }) {
  const { width: W, height: H } = ctx.canvas;
  ctx.clearRect(0, 0, W, H);
  const px = (p) => [(mirror ? 1 - p.x : p.x) * W, p.y * H];
  const r = Math.max(2.5, W / 260);
  for (const h of hands) {
    const color = COLORS[h.hand ?? '?'];
    ctx.strokeStyle = color; ctx.lineWidth = Math.max(2, W / 400);
    ctx.beginPath();
    for (const { start, end } of connections) {
      const [x1, y1] = px(h.landmarks[start]); const [x2, y2] = px(h.landmarks[end]);
      ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
    }
    ctx.stroke();
    h.landmarks.forEach((p, i) => {
      const [x, y] = px(p);
      ctx.beginPath();
      ctx.fillStyle = i === 0 ? '#ffffff' : TIPS.has(i) ? '#ff4d8d' : color;
      ctx.arc(x, y, TIPS.has(i) || i === 0 ? r * 1.4 : r, 0, Math.PI * 2);
      ctx.fill();
      if (showIndices) {
        ctx.fillStyle = '#ffffff'; ctx.font = `${Math.round(r * 3.2)}px system-ui, sans-serif`;
        ctx.fillText(String(i), x + r * 1.6, y - r * 1.2);
      }
    });
    const [wx, wy] = px(h.landmarks[0]);
    const label = `${h.hand === 'Left' ? 'Izquierda' : h.hand === 'Right' ? 'Derecha' : '¿?'} · ${gestureLabel(h.gesture ?? '')}`;
    ctx.font = `600 ${Math.round(W / 45)}px system-ui, sans-serif`;
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(0,0,0,.65)';
    ctx.fillRect(wx - tw / 2 - 6, wy + 10, tw + 12, W / 45 + 10);
    ctx.fillStyle = color;
    ctx.fillText(label, wx - tw / 2, wy + 10 + W / 45);
  }
}
