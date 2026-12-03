// Cinemática PURA de la excavadora: sin Three.js, sin DOM, sin reloj propio (el tiempo llega en step(dt)).
// Así se prueba en Node y se reutiliza igual en CONTROL.
//
// Pose (radianes):
//   swing   giro de la carrocería respecto a las orugas (+ = izquierda), limitado a ±swingLimit
//   boom    brazo principal respecto a la horizontal (+ = arriba)
//   stick   brazo secundario respecto al principal
//   bucket  cucharón respecto al brazo secundario (más negativo = más recogido)
//   x, z    posición del centro de la base sobre el piso (cm); heading = rumbo de las orugas (+ = izquierda)
//   trackL, trackR  avance acumulado de cada oruga (cm) para animar los eslabones
import { BUCKET_PROFILE, CYCLES, DIMS, KINEMATICS } from './config.js';

const RAD = Math.PI / 180;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => { const c = clamp(t, 0, 1); return c * c * (3 - 2 * c); }; // smoothstep

/** Altura (cm) del plano de la tornamesa: origen vertical de la carrocería. */
export const upperBaseY = (dims = DIMS) => dims.track.height + dims.turntable.height;

/**
 * Cinemática directa en el plano del brazo (coordenadas de la carrocería: x al frente, y arriba, cm).
 * Devuelve los pasadores A (pie), B (codo), C (cucharón) y puntos del cucharón; y en ALTURA DEL MUNDO.
 */
export function forwardKinematics(pose, dims = DIMS, profile = BUCKET_PROFILE) {
  const y0 = upperBaseY(dims);
  const A = [dims.boom.footX, dims.boom.footY + y0];
  const b = pose.boom;
  const B = [A[0] + dims.boom.pivotDistance * Math.cos(b), A[1] + dims.boom.pivotDistance * Math.sin(b)];
  const s = b + pose.stick;
  const C = [B[0] + dims.stick.pivotDistance * Math.cos(s), B[1] + dims.stick.pivotDistance * Math.sin(s)];
  const k = s + pose.bucket;
  const ck = Math.cos(k); const sk = Math.sin(k);
  const toWorld = ([px, py]) => [C[0] + px * ck - py * sk, C[1] + px * sk + py * ck];
  return {
    A, B, C,
    tip: toWorld(profile.tip),
    cavity: toWorld(profile.cavity),
    hull: [...profile.shell, profile.tip].map(toWorld)
  };
}

/** Altura (cm) del punto más bajo del cucharón para una pose. */
export function lowestBucketY(pose, dims = DIMS, profile = BUCKET_PROFILE) {
  return Math.min(...forwardKinematics(pose, dims, profile).hull.map((p) => p[1]));
}

/**
 * Ángulo del brazo principal con el que el cucharón toca el piso (bisección).
 * Si no alcanza el piso ni con el brazo al mínimo, devuelve el mínimo.
 */
export function solveGroundBoom(stick, bucket, kin = KINEMATICS, dims = DIMS, profile = BUCKET_PROFILE) {
  const target = kin.groundClearance;
  let lo = kin.boomMinDeg * RAD;
  let hi = kin.boomTopDeg * RAD;
  const f = (boom) => lowestBucketY({ boom, stick, bucket }, dims, profile) - target;
  if (f(lo) >= 0) return lo;
  if (f(hi) <= 0) return hi;
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) hi = mid; else lo = mid;
  }
  return hi;
}

/** Pose objetivo de un ciclo de garra en la fase p ∈ [0,1): { h (0 = piso, 1 = arriba), bucket (rad) }. */
export function cycleTarget(name, p, kin = KINEMATICS, cycles = CYCLES) {
  const c = cycles[name];
  const open = kin.bucketOpenDeg * RAD;
  const curled = kin.bucketCurledDeg * RAD;
  const dump = kin.bucketDumpDeg * RAD;
  const tA = (p - c.descendEnd) / (c.actionEnd - c.descendEnd);
  const tR = (p - c.actionEnd) / (1 - c.actionEnd);
  if (name === 'recoger') {
    if (p < c.descendEnd) return { h: 1 - ease(p / c.descendEnd), bucket: open };
    if (p < c.actionEnd) return { h: 0, bucket: lerp(open, curled, ease(tA)) };
    return { h: ease(tR), bucket: curled };
  }
  // dejar
  if (p < c.descendEnd) return { h: 1 - ease(p / c.descendEnd), bucket: curled };
  if (p < c.actionEnd) return { h: 0, bucket: lerp(curled, dump, ease(tA)) };
  return { h: ease(tR), bucket: lerp(dump, curled, ease(tR)) };
}

/**
 * Estado cinemático de la excavadora.
 * @param {{kin?:object, dims?:object, cycles?:object, profile?:object}} [opts]
 */
export function createCraneState({ kin = KINEMATICS, dims = DIMS, cycles = CYCLES, profile = BUCKET_PROFILE } = {}) {
  const swingLimit = kin.swingLimitDeg * RAD;
  let s;           // pose y posición
  let action = null;
  let cycle = null; // { name, phase }
  let limitHit = null;

  function reset() {
    s = {
      x: 0, z: 0, heading: 0, swing: 0,
      boom: kin.boomTopDeg * RAD, stick: kin.stickRestDeg * RAD, bucket: kin.bucketRestDeg * RAD,
      trackL: 0, trackR: 0
    };
    action = null; cycle = null; limitHit = null;
  }
  reset();

  const groundBoom = (bucket = s.bucket) => solveGroundBoom(s.stick, bucket, kin, dims, profile);
  const heightFraction = () => {
    const g = groundBoom();
    const top = kin.boomTopDeg * RAD;
    return top - g < 1e-6 ? 1 : clamp((s.boom - g) / (top - g), 0, 1);
  };

  function setAction(next) {
    if (next === action) return;
    action = next ?? null;
    limitHit = null;
    if (action?.kind === 'cycle') {
      const c = cycles[action.cycle];
      // Si ya está abajo, empieza directo en el piso (cerrar o soltar) en vez de bajar otra vez.
      cycle = { name: action.cycle, phase: heightFraction() < 0.35 ? c.descendEnd : 0 };
    } else {
      cycle = null;
    }
  }

  /** Avanza dt segundos. Devuelve los eventos ocurridos: grab | release | cycle | limit. */
  function step(dt) {
    const events = [];
    if (!(dt > 0)) return events;
    dt = Math.min(dt, 0.1); // una pestaña congelada no produce saltos enormes
    const limit = (kind) => { if (limitHit !== kind) { limitHit = kind; events.push({ type: 'limit', kind }); } };

    if (action?.kind === 'swing') {
      const next = s.swing + action.dir * kin.swingRateDeg * RAD * dt;
      s.swing = clamp(next, -swingLimit, swingLimit);
      if (s.swing !== next) limit('swing');
    } else if (action?.kind === 'turn') {
      // Giro en el lugar: una oruga avanza y la otra retrocede.
      const dh = action.dir * kin.turnRateDeg * RAD * dt;
      s.heading = (s.heading + dh + Math.PI * 3) % (Math.PI * 2) - Math.PI;
      const arc = dh * (dims.track.innerGap / 2 + dims.track.width / 2);
      s.trackR += arc; s.trackL -= arc;
    } else if (action?.kind === 'drive') {
      const d = action.dir * kin.driveSpeed * dt;
      const nx = s.x + Math.cos(s.heading) * d;
      const nz = s.z - Math.sin(s.heading) * d;
      s.x = clamp(nx, -kin.driveLimit, kin.driveLimit);
      s.z = clamp(nz, -kin.driveLimit, kin.driveLimit);
      if (s.x !== nx || s.z !== nz) limit('drive');
      else { s.trackL += d; s.trackR += d; }
    } else if (action?.kind === 'stick') {
      const next = s.stick + action.dir * kin.stickRateDeg * RAD * dt;
      s.stick = clamp(next, kin.stickMinDeg * RAD, kin.stickMaxDeg * RAD);
      if (s.stick !== next) limit('stick');
    }

    const k = 1 - Math.exp(-kin.smoothing * dt);
    if (cycle) {
      const c = cycles[cycle.name];
      const prev = cycle.phase;
      let phase = prev + dt / kin.cycleSeconds;
      const wrapped = phase >= 1;
      if (wrapped) phase -= 1;
      if ((prev < c.eventAt && (phase >= c.eventAt || wrapped)) || (wrapped && phase >= c.eventAt)) {
        events.push({ type: c.event, cycle: cycle.name });
      }
      if (wrapped) events.push({ type: 'cycle', cycle: cycle.name });
      cycle.phase = phase;
      const t = cycleTarget(cycle.name, phase, kin, cycles);
      s.bucket += (t.bucket - s.bucket) * k;
      const boomTarget = lerp(groundBoom(t.bucket), kin.boomTopDeg * RAD, t.h);
      s.boom += (boomTarget - s.boom) * k;
    }
    // Nunca atraviesa el piso (p. ej. al extender el brazo secundario con la garra abajo).
    const g = groundBoom();
    if (s.boom < g) s.boom = g;
    return events;
  }

  return {
    reset,
    setAction,
    step,
    get action() { return action; },
    get cycle() { return cycle ? { ...cycle } : null; },
    get pose() { return { ...s }; },
    heightFraction,
    kinematics: () => forwardKinematics(s, dims, profile)
  };
}
