// Empuje de cajas: PURO (sin Three.js ni DOM). Resuelve el contacto entre las cajas y las piezas de la
// excavadora separándolas en el plano del piso (XZ), como si la excavadora las arrastrara.
// No es un motor de física completo: no hay inercia ni fricción; basta para que cualquier parte que toque
// una caja la mueva, que una caja empujada empuje a otras y que una caja sin apoyo caiga (scene.js).
//
// Convención de giro (igual que Three.js, rotation.y = θ): el eje local +x apunta a (cos θ, −sin θ) en (x, z).

/**
 * @typedef {{x:number, y:number, z:number, yaw:number}} BoxBody  centro de la caja (cm) y giro sobre Y
 * @typedef {{cx:number, cz:number, hx:number, hz:number, yaw:number, y0:number, y1:number}} Obb  caja orientada
 * @typedef {{x:number, y:number, z:number, r:number}} Sphere
 */

const toLocal = (dx, dz, yaw) => {
  const c = Math.cos(yaw); const s = Math.sin(yaw);
  return [dx * c - dz * s, dx * s + dz * c];
};
const toWorld = (lx, lz, yaw) => {
  const c = Math.cos(yaw); const s = Math.sin(yaw);
  return [lx * c + lz * s, -lx * s + lz * c];
};

/**
 * Empuje horizontal para sacar un círculo (radio r) de una caja orientada. null si no se tocan.
 * @returns {[number, number] | null}  desplazamiento (dx, dz)
 */
export function pushFromObb(px, pz, r, o) {
  const [lx, lz] = toLocal(px - o.cx, pz - o.cz, o.yaw);
  const qx = Math.max(-o.hx, Math.min(o.hx, lx));
  const qz = Math.max(-o.hz, Math.min(o.hz, lz));
  const ex = lx - qx; const ez = lz - qz;
  const d2 = ex * ex + ez * ez;
  if (d2 > 1e-12) {
    if (d2 >= r * r) return null;
    const d = Math.sqrt(d2);
    return toWorld((ex / d) * (r - d), (ez / d) * (r - d), o.yaw);
  }
  // Centro dentro de la caja: sale por la cara más cercana.
  const px1 = o.hx - Math.abs(lx); const pz1 = o.hz - Math.abs(lz);
  if (px1 < pz1) return toWorld(Math.sign(lx || 1) * (px1 + r), 0, o.yaw);
  return toWorld(0, Math.sign(lz || 1) * (pz1 + r), o.yaw);
}

/**
 * Empuje horizontal para separar un círculo de una esfera (si se traslapan también en altura).
 * `fallback` da la dirección cuando los centros coinciden en planta.
 */
export function pushFromSphere(px, py, pz, r, halfH, s, fallback = [1, 0]) {
  const dy = Math.max(0, Math.abs(py - s.y) - halfH); // distancia vertical fuera de la caja
  if (dy >= s.r) return null;
  const reach = Math.sqrt(s.r * s.r - dy * dy) + r;   // alcance horizontal a esa altura
  let dx = px - s.x; let dz = pz - s.z;
  let d = Math.hypot(dx, dz);
  if (d >= reach) return null;
  if (d < 1e-6) { [dx, dz] = fallback; d = Math.hypot(dx, dz) || 1; dx /= d; dz /= d; d = 0; return [dx * reach, dz * reach]; }
  return [(dx / d) * (reach - d), (dz / d) * (reach - d)];
}

/**
 * Resuelve contactos excavadora → cajas y caja ↔ caja. Modifica x, z y yaw de las cajas.
 * @param {BoxBody[]} bodies  solo cajas libres (no cargadas ni cayendo)
 * @param {{obbs:Obb[], spheres:Sphere[], center:[number,number]}} colliders  center = centro del vehículo (giro)
 * @param {{size:number, limit:number, iterations?:number, spin?:number}} opts
 * @returns {boolean[]}  qué cajas se movieron
 */
export function resolvePushes(bodies, colliders, { size, limit, iterations = 3, spin = 0.35 }) {
  const r = size * 0.55;          // la caja se aproxima por un círculo en planta
  const halfH = size / 2;
  const moved = bodies.map(() => false);
  const apply = (i, d) => {
    const b = bodies[i];
    b.x += d[0]; b.z += d[1];
    // Giro leve: el empuje tangencial respecto al centro del vehículo hace rodar la caja sobre su eje.
    const ox = b.x - colliders.center[0]; const oz = b.z - colliders.center[1];
    const len = Math.hypot(ox, oz) || 1;
    b.yaw += spin * ((ox * d[1] - oz * d[0]) / len);
    moved[i] = true;
  };
  for (let it = 0; it < iterations; it += 1) {
    bodies.forEach((b, i) => {
      for (const o of colliders.obbs) {
        if (b.y + halfH <= o.y0 || b.y - halfH >= o.y1) continue;
        const d = pushFromObb(b.x, b.z, r, o);
        if (d) apply(i, d);
      }
      const out = [b.x - colliders.center[0], b.z - colliders.center[1]];
      for (const s of colliders.spheres) {
        const d = pushFromSphere(b.x, b.y, b.z, r, halfH, s, out);
        if (d) apply(i, d);
      }
    });
    // Caja ↔ caja (a la misma altura): cada una se aparta la mitad.
    for (let i = 0; i < bodies.length; i += 1) {
      for (let j = i + 1; j < bodies.length; j += 1) {
        const a = bodies[i]; const b = bodies[j];
        if (Math.abs(a.y - b.y) >= size * 0.9) continue;
        let dx = b.x - a.x; let dz = b.z - a.z;
        let d = Math.hypot(dx, dz);
        const min = 2 * r * 0.92;
        if (d >= min) continue;
        if (d < 1e-6) { dx = 1; dz = 0; d = 1e-6; }
        const k = (min - d) / 2 / Math.max(d, 1e-6);
        a.x -= dx * k; a.z -= dz * k; b.x += dx * k; b.z += dz * k;
        moved[i] = true; moved[j] = true;
      }
    }
  }
  for (const b of bodies) {
    b.x = Math.max(-limit, Math.min(limit, b.x));
    b.z = Math.max(-limit, Math.min(limit, b.z));
  }
  return moved;
}
