// Motor de gestos: FUNCIONES PURAS. No usa DOM, red, reloj ni estado global.
// Entrada: 21 landmarks normalizados de MediaPipe ({x,y,z}, x/y en [0,1] del fotograma SIN espejo),
// lateralidad ya corregida ('Left'|'Right'), configuración y contexto (aspecto, calibración, gesto previo).
// Salida: gesto candidato + métricas. El filtro temporal y el arbitraje viven en command-controller.js.
//
// Índices: 0 muñeca · 1–4 pulgar · 5–8 índice · 9–12 medio · 13–16 anular · 17–20 meñique.
// Marco "usuario": +x = derecha del usuario, +y = arriba. En la imagen cruda de una cámara frontal
// la derecha del usuario aparece a la IZQUIERDA (x menor), por eso ux = -x · aspecto.

export const LANDMARK = Object.freeze({
  WRIST: 0, THUMB_TIP: 4, INDEX_MCP: 5, INDEX_TIP: 8, MIDDLE_MCP: 9, PINKY_MCP: 17
});

export const FINGERS = Object.freeze({
  index: [5, 6, 7, 8],
  middle: [9, 10, 11, 12],
  ring: [13, 14, 15, 16],
  pinky: [17, 18, 19, 20]
});

export const GESTURES = Object.freeze([
  'NEUTRAL', 'TILT_LEFT', 'TILT_RIGHT', 'POINT_UP', 'POINT_DOWN', 'VICTORY', 'PINCH', 'FIST', 'AMBIGUOUS'
]);

const DEG = 180 / Math.PI;

/** Convierte un landmark al marco del usuario (unidades de altura del fotograma). */
export function toUserFrame(p, aspect = 1) {
  return { x: -p.x * aspect, y: -p.y, z: -(p.z ?? 0) * aspect };
}

function sub(a, b) { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
function norm(v) { return Math.hypot(v.x, v.y, v.z); }
function dist2d(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

/** Ángulo (grados) entre dos vectores; 0 = misma dirección. */
export function angleBetween(u, v) {
  const nu = norm(u); const nv = norm(v);
  if (nu === 0 || nv === 0) return NaN;
  const c = (u.x * v.x + u.y * v.y + u.z * v.z) / (nu * nv);
  return Math.acos(Math.min(1, Math.max(-1, c))) * DEG;
}

/** Ángulo (grados) de un vector 2D respecto a la vertical hacia arriba; + = hacia la derecha del usuario. */
export function angleFromUp(v) {
  return Math.atan2(v.x, v.y) * DEG;
}

/** Curvatura del dedo: suma de los quiebres en PIP y DIP (0° = dedo recto). */
export function fingerCurl(pts, [mcp, pip, dip, tip]) {
  const a = angleBetween(sub(pts[pip], pts[mcp]), sub(pts[dip], pts[pip]));
  const b = angleBetween(sub(pts[tip], pts[dip]), sub(pts[dip], pts[pip]));
  return a + b;
}

/** Métricas geométricas de una mano. Pura. */
export function computeMetrics(landmarks, aspect = 1) {
  const pts = landmarks.map((p) => toUserFrame(p, aspect));
  const wrist = pts[LANDMARK.WRIST];
  const midMcp = pts[LANDMARK.MIDDLE_MCP];
  const palmVec = sub(midMcp, wrist);
  const palmLength = Math.hypot(palmVec.x, palmVec.y); // 2D: estable frente al ruido de z
  const curls = {};
  for (const [name, idx] of Object.entries(FINGERS)) curls[name] = fingerCurl(pts, idx);
  return {
    palmLength,
    tiltDeg: angleFromUp(palmVec),
    curls,
    pinchRatio: palmLength > 0 ? dist2d(pts[LANDMARK.THUMB_TIP], pts[LANDMARK.INDEX_TIP]) / palmLength : Infinity,
    indexDirDeg: angleFromUp(sub(pts[LANDMARK.INDEX_TIP], pts[LANDMARK.INDEX_MCP]))
  };
}

function fingerState(curl, cfg) {
  if (!Number.isFinite(curl)) return 'unknown';
  if (curl <= cfg.fingerExtendedMaxDeg) return 'extended';
  if (curl >= cfg.fingerFoldedMinDeg) return 'folded';
  return 'unknown';
}

/**
 * Clasifica una mano.
 * @param {Array<{x:number,y:number,z?:number}>} landmarks 21 puntos normalizados
 * @param {'Left'|'Right'} handedness lateralidad ya corregida
 * @param {object} cfg GESTURE_CONFIG
 * @param {{aspect?:number, tiltOffsetDeg?:number, prev?:string}} ctx
 * @returns {{hand:string, gesture:string, reason:string, heuristicScore:number, metrics:object, fingers:object}}
 */
export function classifyHand(landmarks, handedness, cfg, ctx = {}) {
  const base = { hand: handedness, gesture: 'AMBIGUOUS', reason: '', heuristicScore: 0, metrics: null, fingers: null };
  if (!Array.isArray(landmarks) || landmarks.length !== 21 || landmarks.some((p) => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
    return { ...base, reason: 'landmarks inválidos' };
  }
  const m = computeMetrics(landmarks, ctx.aspect ?? 1);
  const tilt = m.tiltDeg - (ctx.tiltOffsetDeg ?? 0);
  const metrics = { ...m, tiltDeg: tilt };
  const fingers = {};
  for (const [name, curl] of Object.entries(m.curls)) fingers[name] = fingerState(curl, cfg);
  const decisive = Object.values(fingers).filter((s) => s !== 'unknown').length;
  // Score HEURÍSTICO (no es la confianza del modelo): fracción de dedos con estado claro.
  const out = { ...base, metrics, fingers, heuristicScore: decisive / 4 };

  if (m.palmLength < cfg.minPalmLength) return { ...out, reason: 'mano demasiado lejos' };

  const { index, middle, ring, pinky } = fingers;
  const prev = ctx.prev;

  if (index === 'folded' && middle === 'folded' && ring === 'folded' && pinky === 'folded') {
    return { ...out, gesture: 'FIST', reason: 'cuatro dedos flexionados' };
  }

  // Pinza (señal OK): pulgar e índice juntos, medio/anular/meñique extendidos. Histéresis en el umbral.
  const pinchLimit = prev === 'PINCH' ? cfg.pinchExit : cfg.pinchEnter;
  if (m.pinchRatio < pinchLimit && middle === 'extended' && ring === 'extended' && pinky === 'extended') {
    return { ...out, gesture: 'PINCH', reason: `pinza ${m.pinchRatio.toFixed(2)}` };
  }

  if (index === 'extended' && middle === 'folded' && ring === 'folded' && pinky === 'folded') {
    const a = Math.abs(m.indexDirDeg);
    if (a <= cfg.pointConeDeg) return { ...out, gesture: 'POINT_UP', reason: 'índice arriba' };
    if (a >= 180 - cfg.pointConeDeg) return { ...out, gesture: 'POINT_DOWN', reason: 'índice abajo' };
    return { ...out, reason: 'índice sin dirección clara' };
  }

  if (index === 'extended' && middle === 'extended' && ring === 'folded' && pinky === 'folded') {
    return { ...out, gesture: 'VICTORY', reason: 'índice y medio' };
  }

  if (index === 'extended' && middle === 'extended' && ring === 'extended' && pinky === 'extended') {
    if (Math.abs(tilt) > cfg.tiltMaxDeg) return { ...out, reason: `mano invertida o de lado (${tilt.toFixed(0)}°)` };
    // Zona muerta: |θ| < tiltEnterDeg es neutral; ya inclinada, se mantiene hasta bajar de tiltExitDeg.
    if (prev === 'TILT_LEFT' && tilt <= -cfg.tiltExitDeg) return { ...out, gesture: 'TILT_LEFT', reason: 'inclinación (histéresis)' };
    if (prev === 'TILT_RIGHT' && tilt >= cfg.tiltExitDeg) return { ...out, gesture: 'TILT_RIGHT', reason: 'inclinación (histéresis)' };
    if (tilt <= -cfg.tiltEnterDeg) return { ...out, gesture: 'TILT_LEFT', reason: `inclinación ${tilt.toFixed(0)}°` };
    if (tilt >= cfg.tiltEnterDeg) return { ...out, gesture: 'TILT_RIGHT', reason: `inclinación ${tilt.toFixed(0)}°` };
    return { ...out, gesture: 'NEUTRAL', reason: 'mano abierta en zona muerta' };
  }

  return { ...out, reason: 'combinación de dedos no reconocida' };
}

/**
 * Lateralidad corregida: MediaPipe reporta la mano real del sujeto cuando la imagen NO está espejada.
 * `inverted` sale de la calibración por si el navegador/cámara entrega la imagen ya espejada.
 */
export function resolveHandedness(label, inverted = false) {
  if (label !== 'Left' && label !== 'Right') return null;
  if (!inverted) return label;
  return label === 'Left' ? 'Right' : 'Left';
}

/**
 * Calibración (pura): recibe muestras con ambas manos abiertas y verticales.
 * samples: [{hands:[{label:'Left'|'Right', landmarks}]}]
 * - Lateralidad: con las manos sin cruzar, la izquierda del usuario aparece con x MAYOR en la imagen cruda.
 * - Neutral: promedio de la inclinación 0→9 de cada mano, que se resta después.
 */
export function calibrate(samples, aspect = 1) {
  let consistent = 0; let inverted = 0;
  const tilts = { Left: [], Right: [] };
  const palms = { Left: [], Right: [] };
  for (const s of samples) {
    if (!s?.hands || s.hands.length !== 2) continue;
    const [a, b] = s.hands;
    if (a.label === b.label) continue;
    const userLeft = a.landmarks[0].x > b.landmarks[0].x ? a : b;
    if (userLeft.label === 'Left') consistent += 1; else inverted += 1;
  }
  const isInverted = inverted > consistent;
  for (const s of samples) {
    if (!s?.hands || s.hands.length !== 2) continue;
    for (const h of s.hands) {
      const hand = resolveHandedness(h.label, isInverted);
      if (!hand) continue;
      const m = computeMetrics(h.landmarks, aspect);
      tilts[hand].push(m.tiltDeg);
      palms[hand].push(m.palmLength);
    }
  }
  const mean = (arr) => (arr.length ? arr.reduce((x, y) => x + y, 0) / arr.length : NaN);
  const votes = consistent + inverted;
  const ok = votes > 0 && tilts.Left.length > 0 && tilts.Right.length > 0;
  return {
    ok,
    reason: ok ? '' : 'se necesitan ambas manos visibles y sin cruzar',
    handednessInverted: isInverted,
    agreement: votes ? Math.max(consistent, inverted) / votes : 0,
    Left: { tiltOffsetDeg: mean(tilts.Left), palmLength: mean(palms.Left) },
    Right: { tiltOffsetDeg: mean(tilts.Right), palmLength: mean(palms.Right) }
  };
}
