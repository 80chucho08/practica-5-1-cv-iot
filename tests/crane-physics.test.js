// Empuje de cajas (js/crane-sim/physics.js): contacto con orugas/carrocería, brazos y entre cajas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pushFromObb, pushFromSphere, resolvePushes } from '../js/crane-sim/physics.js';

const SIZE = 1.2;
const OPTS = { size: SIZE, limit: 29 };
const body = (x, z, y = SIZE / 2) => ({ x, y, z, yaw: 0 });
const obb = (o = {}) => ({ cx: 0, cz: 0, hx: 3.25, hz: 2, yaw: 0, y0: 0, y1: 1.5, ...o });

test('una caja lejos no se mueve', () => {
  const b = [body(10, 0)];
  const moved = resolvePushes(b, { obbs: [obb()], spheres: [], center: [0, 0] }, OPTS);
  assert.deepEqual(moved, [false]);
  assert.equal(b[0].x, 10);
});

test('las orugas empujan la caja hacia afuera al avanzar', () => {
  const b = [body(3.6, 0)]; // toca el frente (3.25) con su radio
  resolvePushes(b, { obbs: [obb()], spheres: [], center: [0, 0] }, OPTS);
  assert.ok(b[0].x >= 3.25 + SIZE * 0.55 - 1e-6, `x=${b[0].x}`);
  assert.ok(Math.abs(b[0].z) < 1e-9);
});

test('una caja dentro de la caja orientada sale por la cara más cercana (con giro)', () => {
  const yaw = Math.PI / 2; // el frente del vehículo apunta a −Z
  const d = pushFromObb(0, -3, 0.66, obb({ yaw }));
  assert.ok(d);
  assert.ok(d[1] < 0 && Math.abs(d[0]) < 1e-9, `d=${d}`); // empujada hacia −Z
});

test('la carrocería no toca cajas en el piso (está por encima) pero sí una apilada', () => {
  const upper = obb({ y0: 1.68, y1: 4.3, hx: 2.75 });
  const piso = [body(2.9, 0)];
  resolvePushes(piso, { obbs: [upper], spheres: [], center: [0, 0] }, OPTS);
  assert.equal(piso[0].x, 2.9);
  const apilada = [body(2.9, 0, SIZE * 1.5)];
  resolvePushes(apilada, { obbs: [upper], spheres: [], center: [0, 0] }, OPTS);
  assert.ok(apilada[0].x > 2.9);
});

test('una esfera del brazo empuja en horizontal solo si alcanza la altura de la caja', () => {
  assert.equal(pushFromSphere(0, 0.6, 0, 0.66, 0.6, { x: 0.5, y: 3, z: 0, r: 0.4 }), null);
  const d = pushFromSphere(0, 0.6, 0, 0.66, 0.6, { x: 0.5, y: 1.0, z: 0, r: 0.4 });
  assert.ok(d && d[0] < 0 && d[1] === 0);
});

test('al girar la cabina el cucharón arrastra la caja y la hace rotar', () => {
  const b = [body(6, 0.2)];
  resolvePushes(b, { obbs: [], spheres: [{ x: 6, y: 0.5, z: -0.2, r: 0.4 }], center: [0, 0] }, OPTS);
  assert.ok(b[0].z > 0.2, 'se aparta del cucharón');
  assert.notEqual(b[0].yaw, 0, 'gira un poco');
});

test('una caja empujada empuja a la de al lado', () => {
  const b = [body(3.6, 0), body(4.6, 0)];
  const moved = resolvePushes(b, { obbs: [obb()], spheres: [], center: [0, 0] }, OPTS);
  assert.deepEqual(moved, [true, true]);
  assert.ok(b[1].x - b[0].x >= SIZE * 0.55 * 2 * 0.92 - 0.05);
});

test('las cajas no salen del piso', () => {
  const b = [body(28.9, 0)];
  resolvePushes(b, { obbs: [obb({ cx: 26 })], spheres: [], center: [26, 0] }, OPTS);
  assert.ok(b[0].x <= 29);
});
