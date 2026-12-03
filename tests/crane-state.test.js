// Cinemática pura del simulador 3D (js/crane-sim/state.js): límites, ciclos y contacto con el piso.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCraneState, lowestBucketY, solveGroundBoom, cycleTarget } from '../js/crane-sim/state.js';
import { CYCLES, KINEMATICS, SYMBOL_ACTIONS } from '../js/crane-sim/config.js';
import { SYMBOLS } from '../js/config.js';

const RAD = Math.PI / 180;
// El brazo secundario no tiene comando en el vehículo real; se prueba con la acción directa.
const STICK_IN = { kind: 'stick', dir: -1 };
const STICK_OUT = { kind: 'stick', dir: +1 };
const run = (st, seconds, dt = 1 / 60) => {
  const events = [];
  for (let t = 0; t < seconds; t += dt) events.push(...st.step(dt));
  return events;
};

test('cada símbolo sostenido del controlador tiene una acción en el simulador', () => {
  for (const [name, def] of Object.entries(SYMBOLS)) {
    if (def.tipo === 'sostenido') assert.ok(SYMBOL_ACTIONS[name], `${name} sin acción 3D`);
  }
});

test('garra izquierda/derecha giran la cabina con límite de ±90° y avisan una sola vez', () => {
  const st = createCraneState();
  st.setAction(SYMBOL_ACTIONS.GARRA_IZQUIERDA);
  const ev = run(st, 5);
  assert.ok(Math.abs(st.pose.swing - KINEMATICS.swingLimitDeg * RAD) < 1e-9);
  assert.equal(ev.filter((e) => e.type === 'limit').length, 1);
  st.setAction(SYMBOL_ACTIONS.GARRA_DERECHA);
  run(st, 10);
  assert.ok(Math.abs(st.pose.swing + KINEMATICS.swingLimitDeg * RAD) < 1e-9);
});

test('grúa izquierda/derecha giran TODO el vehículo con las orugas, sin límite', () => {
  const st = createCraneState();
  st.setAction(SYMBOL_ACTIONS.GRUA_IZQUIERDA);
  const ev = run(st, 1);
  assert.ok(Math.abs(st.pose.heading - KINEMATICS.turnRateDeg * RAD) < 0.02);
  assert.equal(st.pose.swing, 0, 'la cabina no gira respecto a las orugas');
  assert.ok(st.pose.trackR > 0 && st.pose.trackL < 0, 'las orugas giran en sentido opuesto');
  assert.equal(ev.filter((e) => e.type === 'limit').length, 0);
  run(st, 20); // más de una vuelta: el rumbo se mantiene en [−π, π)
  assert.ok(st.pose.heading >= -Math.PI && st.pose.heading < Math.PI);
  st.setAction(SYMBOL_ACTIONS.GRUA_DERECHA);
  run(st, 1);
  assert.equal(st.pose.x, 0); assert.equal(st.pose.z, 0);
});

test('avanzar sigue el rumbo de las orugas', () => {
  const st = createCraneState();
  st.setAction(SYMBOL_ACTIONS.GRUA_IZQUIERDA);
  run(st, 90 / KINEMATICS.turnRateDeg); // ≈ 90° a la izquierda: el frente apunta a −Z
  st.setAction(SYMBOL_ACTIONS.GRUA_ADELANTE);
  run(st, 1);
  assert.ok(st.pose.z < -2.5 && Math.abs(st.pose.x) < 0.3, `x=${st.pose.x} z=${st.pose.z}`);
});

test('sin acción (DETENER) la pose queda congelada', () => {
  const st = createCraneState();
  st.setAction(SYMBOL_ACTIONS.GARRA_IZQUIERDA);
  run(st, 0.5);
  st.setAction(null);
  const before = st.pose;
  run(st, 2);
  assert.deepEqual(st.pose, before);
});

test('avanzar y retroceder mueven la base y respetan el área', () => {
  const st = createCraneState();
  st.setAction(SYMBOL_ACTIONS.GRUA_ADELANTE);
  run(st, 1);
  assert.ok(Math.abs(st.pose.x - KINEMATICS.driveSpeed) < 0.1);
  run(st, 60);
  assert.equal(st.pose.x, KINEMATICS.driveLimit);
  st.setAction(SYMBOL_ACTIONS.GRUA_ATRAS);
  run(st, 1);
  assert.ok(st.pose.x < KINEMATICS.driveLimit);
});

test('garra arriba repite el ciclo de recoger sin límite mientras se mantenga', () => {
  const st = createCraneState();
  st.setAction(SYMBOL_ACTIONS.GARRA_ARRIBA);
  const ev = run(st, KINEMATICS.cycleSeconds * 4 + 0.1);
  assert.equal(ev.filter((e) => e.type === 'grab').length, 4);
  assert.equal(ev.filter((e) => e.type === 'cycle').length, 4);
  assert.equal(ev.filter((e) => e.type === 'release').length, 0);
});

test('garra abajo repite el ciclo de dejar', () => {
  const st = createCraneState();
  st.setAction(SYMBOL_ACTIONS.GARRA_ABAJO);
  const ev = run(st, KINEMATICS.cycleSeconds * 3 + 0.1);
  assert.equal(ev.filter((e) => e.type === 'release').length, 3);
});

test('el cucharón toca el piso en el ciclo y nunca lo atraviesa', () => {
  const st = createCraneState();
  st.setAction(SYMBOL_ACTIONS.GARRA_ARRIBA);
  let min = Infinity;
  for (let i = 0; i < 600; i += 1) { st.step(1 / 60); min = Math.min(min, lowestBucketY(st.pose)); }
  assert.ok(min >= KINEMATICS.groundClearance - 1e-6, `atraviesa el piso: ${min}`);
  assert.ok(min < KINEMATICS.groundClearance + 0.25, `no llega al piso: ${min}`);
  // Extender el brazo secundario con la garra abajo tampoco lo mete al piso.
  st.setAction(STICK_OUT);
  for (let i = 0; i < 300; i += 1) { st.step(1 / 60); assert.ok(lowestBucketY(st.pose) >= KINEMATICS.groundClearance - 1e-6); }
});

test('el brazo secundario (sin comando asignado) respeta sus límites', () => {
  const st = createCraneState();
  st.setAction(STICK_IN);
  run(st, 5);
  assert.ok(Math.abs(st.pose.stick - KINEMATICS.stickMinDeg * RAD) < 1e-9);
  st.setAction(STICK_OUT);
  run(st, 8);
  assert.ok(Math.abs(st.pose.stick - KINEMATICS.stickMaxDeg * RAD) < 1e-9);
});

test('solveGroundBoom deja el punto más bajo a la holgura configurada', () => {
  for (const bucketDeg of [KINEMATICS.bucketOpenDeg, KINEMATICS.bucketCurledDeg, KINEMATICS.bucketDumpDeg]) {
    const boom = solveGroundBoom(KINEMATICS.stickRestDeg * RAD, bucketDeg * RAD);
    const y = lowestBucketY({ boom, stick: KINEMATICS.stickRestDeg * RAD, bucket: bucketDeg * RAD });
    assert.ok(Math.abs(y - KINEMATICS.groundClearance) < 1e-3, `cucharón ${bucketDeg}°: ${y}`);
  }
});

test('cycleTarget es continuo en las fronteras de fase', () => {
  for (const name of Object.keys(CYCLES)) {
    for (const p of [CYCLES[name].descendEnd, CYCLES[name].actionEnd]) {
      const a = cycleTarget(name, p - 1e-6); const b = cycleTarget(name, p + 1e-6);
      assert.ok(Math.abs(a.h - b.h) < 1e-3 && Math.abs(a.bucket - b.bucket) < 1e-3, `${name} salta en ${p}`);
    }
  }
});
