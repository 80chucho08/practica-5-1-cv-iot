// Generador de manos sintéticas (21 landmarks normalizados, imagen SIN espejo) para pruebas unitarias.
// Se construye en el marco del usuario (+x derecha del usuario, +y arriba, +z hacia la cámara)
// y se convierte al marco de MediaPipe: x = cx - ux/aspect, y = cy - uy, z = -uz/aspect.

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 - 0.5; };
}

const rad = (d) => (d * Math.PI) / 180;
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const mul = (a, k) => ({ x: a.x * k, y: a.y * k, z: a.z * k });

// Rota el vector `d` (en el plano d–z) un ángulo hacia la cámara: simula la flexión del dedo.
function bend(d, deg) {
  const c = Math.cos(rad(deg)); const s = Math.sin(rad(deg));
  return { x: d.x * c, y: d.y * c, z: s };
}

/**
 * @param {object} o
 * @param {'Left'|'Right'} [o.hand]
 * @param {number} [o.tilt] inclinación 0→9 en grados (+ = hacia la derecha del usuario)
 * @param {{index?:string,middle?:string,ring?:string,pinky?:string}} [o.fingers] 'extended'|'folded'
 * @param {number} [o.indexDir] dirección del índice en grados (0 arriba, 180 abajo); por omisión = tilt
 * @param {boolean} [o.pinch] coloca la punta del pulgar sobre la del índice
 * @param {number} [o.pinchGap] separación 4–8 relativa a la palma cuando pinch=true
 * @param {number} [o.cx] centro x de la muñeca (0–1)
 * @param {number} [o.cy] centro y de la muñeca (0–1)
 * @param {number} [o.palm] longitud de palma 0–9 (unidades de altura)
 * @param {number} [o.aspect] ancho/alto del fotograma
 * @param {number} [o.noise] ruido uniforme ±noise
 * @param {number} [o.seed]
 */
export function syntheticHand(o = {}) {
  const {
    hand = 'Right', tilt = 0, fingers = {}, indexDir, pinch = false, pinchGap = 0.1,
    cx = hand === 'Left' ? 0.7 : 0.3, cy = 0.75, palm = 0.2, aspect = 16 / 9, noise = 0, seed = 1
  } = o;
  const st = { index: 'extended', middle: 'extended', ring: 'extended', pinky: 'extended', ...fingers };
  const L = palm;
  const u = { x: Math.sin(rad(tilt)), y: Math.cos(rad(tilt)), z: 0 };
  const r = { x: Math.cos(rad(tilt)), y: -Math.sin(rad(tilt)), z: 0 };
  const s = hand === 'Right' ? -1 : 1; // lado del pulgar (hacia el centro del cuerpo)
  const W = { x: 0, y: 0, z: 0 };
  const pts = new Array(21);
  pts[0] = W;

  const mcp = {
    index: add(mul(u, 0.95 * L), mul(r, s * 0.22 * L)),
    middle: mul(u, L),
    ring: add(mul(u, 0.93 * L), mul(r, -s * 0.18 * L)),
    pinky: add(mul(u, 0.82 * L), mul(r, -s * 0.36 * L))
  };
  const base = { index: 5, middle: 9, ring: 13, pinky: 17 };
  const segs = [0.38 * L, 0.24 * L, 0.2 * L];
  for (const name of Object.keys(base)) {
    const i = base[name];
    let d = u;
    if (name === 'index' && indexDir !== undefined) d = { x: Math.sin(rad(indexDir)), y: Math.cos(rad(indexDir)), z: 0 };
    const folded = st[name] === 'folded';
    const dirs = folded ? [bend(d, 70), bend(d, 150), bend(d, 220)] : [d, d, d];
    pts[i] = mcp[name];
    pts[i + 1] = add(pts[i], mul(dirs[0], segs[0]));
    pts[i + 2] = add(pts[i + 1], mul(dirs[1], segs[1]));
    pts[i + 3] = add(pts[i + 2], mul(dirs[2], segs[2]));
  }

  // Pulgar: sale hacia su lado y hacia arriba.
  const td = { x: r.x * s * 0.8 + u.x * 0.6, y: r.y * s * 0.8 + u.y * 0.6, z: 0 };
  pts[1] = add(W, mul(td, 0.25 * L));
  pts[2] = add(pts[1], mul(td, 0.25 * L));
  pts[3] = add(pts[2], mul(td, 0.2 * L));
  pts[4] = add(pts[3], mul(td, 0.18 * L));
  if (pinch) pts[4] = add(pts[8], { x: pinchGap * L, y: 0, z: 0 });

  const rand = rng(seed);
  return pts.map((p) => ({
    x: cx - p.x / aspect + noise * rand(),
    y: cy - p.y + noise * rand(),
    z: -p.z / aspect + noise * rand()
  }));
}
