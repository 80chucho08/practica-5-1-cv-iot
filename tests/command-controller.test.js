import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONTROL_CONFIG, GESTURE_MAP, SYMBOLS } from '../js/config.js';
import { combineHands, createCommandController, STATES } from '../js/command-controller.js';

const flush = () => new Promise((r) => setImmediate(r));
const C = (kind, symbol = '', reason = '') => ({ kind, symbol: symbol || undefined, reason, key: `${kind}:${symbol}` });
const NEUTRAL = C('NEUTRAL');

// Sender falso: registra llamadas y permite resolver/rechazar a mano.
function fakeSender({ fail = false } = {}) {
  const calls = [];
  const pending = [];
  return {
    calls,
    pending,
    send(symbol) {
      calls.push(symbol);
      return new Promise((resolve, reject) => pending.push({ resolve, reject, symbol }));
    },
    stop() {
      calls.push('STOP');
      return fail ? Promise.reject(new Error('sin red')) : Promise.resolve({ status: 200 });
    },
    resolveAll() { while (pending.length) pending.shift().resolve({ status: 200 }); },
    rejectAll() { while (pending.length) pending.shift().reject(new Error('HTTP 500')); }
  };
}

function setup(opts) {
  const sender = fakeSender(opts);
  const ctrl = createCommandController({ config: CONTROL_CONFIG, symbols: SYMBOLS, sender, now: () => 0 });
  const events = [];
  ctrl.on((e) => events.push(e));
  return { sender, ctrl, events };
}

// Alimenta `cand` cada 16 ms desde t0 hasta t1 (inclusive).
function feed(ctrl, cand, t0, t1) { for (let t = t0; t <= t1; t += 16) ctrl.update(cand, t); ctrl.update(cand, t1); }

async function armedAndNeutral(opts) {
  const s = setup(opts);
  s.ctrl.start(STATES.ARMADO);
  feed(s.ctrl, NEUTRAL, 0, 300);
  return s;
}

test('combineHands: ambos puños, pérdida, conflicto, neutral y mapeo', () => {
  const h = (gesture) => ({ gesture });
  assert.equal(combineHands({ Left: h('FIST'), Right: h('FIST') }, GESTURE_MAP, SYMBOLS).kind, 'STOP');
  assert.equal(combineHands({ Left: h('NEUTRAL'), Right: null }, GESTURE_MAP, SYMBOLS).kind, 'LOSS');
  assert.equal(combineHands({}, GESTURE_MAP, SYMBOLS).kind, 'LOSS');
  assert.equal(combineHands({ Left: h('TILT_LEFT'), Right: h('POINT_UP') }, GESTURE_MAP, SYMBOLS).kind, 'CONFLICT');
  assert.equal(combineHands({ Left: h('NEUTRAL'), Right: h('NEUTRAL') }, GESTURE_MAP, SYMBOLS).kind, 'NEUTRAL');
  assert.equal(combineHands({ Left: h('NEUTRAL'), Right: h('AMBIGUOUS') }, GESTURE_MAP, SYMBOLS).kind, 'AMBIGUOUS');
  assert.equal(combineHands({ Left: h('FIST'), Right: h('NEUTRAL') }, GESTURE_MAP, SYMBOLS).kind, 'AMBIGUOUS');
  const mv = combineHands({ Left: h('TILT_LEFT'), Right: h('NEUTRAL') }, GESTURE_MAP, SYMBOLS);
  assert.deepEqual([mv.kind, mv.symbol, mv.hand], ['MOVE', 'GRUA_IZQUIERDA', 'Left']);
  const tg = combineHands({ Left: h('NEUTRAL'), Right: h('PINCH') }, GESTURE_MAP, SYMBOLS);
  assert.deepEqual([tg.kind, tg.symbol], ['TOGGLE', 'LUZ']);
});

test('inicia enclavado: no envía hasta ver neutral', async () => {
  const { sender, ctrl } = setup();
  ctrl.start(STATES.ARMADO);
  feed(ctrl, C('MOVE', 'GRUA_DERECHA'), 0, 600);
  assert.deepEqual(sender.calls, []);
});

test('DESARMADO nunca envía', () => {
  const { sender, ctrl } = setup();
  feed(ctrl, NEUTRAL, 0, 300);
  feed(ctrl, C('MOVE', 'GRUA_DERECHA'), 316, 900);
  assert.deepEqual(sender.calls, []);
});

test('filtro de 250 ms y un solo envío por transición (sin ráfagas)', async () => {
  const { sender, ctrl } = await armedAndNeutral();
  const mv = C('MOVE', 'GRUA_DERECHA');
  ctrl.update(mv, 1000);
  ctrl.update(mv, 1249);
  assert.deepEqual(sender.calls, []);
  ctrl.update(mv, 1250);
  assert.deepEqual(sender.calls, ['GRUA_DERECHA']);
  feed(ctrl, mv, 1266, 3000);
  sender.resolveAll(); await flush();
  feed(ctrl, mv, 3016, 5000);
  assert.deepEqual(sender.calls, ['GRUA_DERECHA']);
  assert.equal(ctrl.getState().activeSymbol, 'GRUA_DERECHA');
});

test('gesto inestable (parpadeo) no envía', async () => {
  const { sender, ctrl } = await armedAndNeutral();
  for (let t = 1000; t < 2000; t += 100) { ctrl.update(C('MOVE', 'GRUA_DERECHA'), t); ctrl.update(NEUTRAL, t + 50); }
  assert.deepEqual(sender.calls, []);
});

test('ambos puños: DETENER inmediato y una sola vez', async () => {
  const { sender, ctrl } = await armedAndNeutral();
  feed(ctrl, C('MOVE', 'GARRA_ARRIBA'), 1000, 1300);
  sender.resolveAll(); await flush();
  ctrl.update(C('STOP', '', 'ambos puños'), 1400);
  assert.deepEqual(sender.calls, ['GARRA_ARRIBA', 'STOP']);
  feed(ctrl, C('STOP', '', 'ambos puños'), 1416, 2000);
  assert.deepEqual(sender.calls, ['GARRA_ARRIBA', 'STOP']);
  assert.equal(ctrl.getState().activeSymbol, null);
});

test('pérdida de mano: DETENER a los 200 ms y no reanuda sin neutral', async () => {
  const { sender, ctrl } = await armedAndNeutral();
  const mv = C('MOVE', 'GRUA_ATRAS');
  feed(ctrl, mv, 1000, 1300);
  sender.resolveAll(); await flush();
  const loss = C('LOSS', '', 'sin seguimiento');
  ctrl.update(loss, 2000);
  ctrl.update(loss, 2199);
  assert.deepEqual(sender.calls, ['GRUA_ATRAS']);
  ctrl.update(loss, 2200);
  assert.deepEqual(sender.calls, ['GRUA_ATRAS', 'STOP']);
  await flush();
  feed(ctrl, mv, 2300, 3000); // vuelve la mano con el mismo gesto: NO se reanuda
  assert.deepEqual(sender.calls, ['GRUA_ATRAS', 'STOP']);
  feed(ctrl, NEUTRAL, 3016, 3300);
  feed(ctrl, mv, 3316, 3600);
  assert.deepEqual(sender.calls, ['GRUA_ATRAS', 'STOP', 'GRUA_ATRAS']);
});

test('conflicto entre manos: DETENER', async () => {
  const { sender, ctrl } = await armedAndNeutral();
  feed(ctrl, C('MOVE', 'GRUA_DERECHA'), 1000, 1300);
  sender.resolveAll(); await flush();
  feed(ctrl, C('CONFLICT', '', 'conflicto'), 1400, 1650);
  assert.deepEqual(sender.calls, ['GRUA_DERECHA', 'STOP']);
});

test('cambio de dirección: DETENER y luego el nuevo movimiento, en orden', async () => {
  const { sender, ctrl } = await armedAndNeutral();
  feed(ctrl, C('MOVE', 'GRUA_DERECHA'), 1000, 1300);
  sender.resolveAll(); await flush();
  const izq = C('MOVE', 'GRUA_IZQUIERDA');
  feed(ctrl, izq, 1400, 1700);
  assert.deepEqual(sender.calls, ['GRUA_DERECHA', 'STOP']);
  await flush();
  feed(ctrl, izq, 1716, 1800);
  assert.deepEqual(sender.calls, ['GRUA_DERECHA', 'STOP', 'GRUA_IZQUIERDA']);
});

test('volver a neutral detiene el movimiento sostenido', async () => {
  const { sender, ctrl } = await armedAndNeutral();
  feed(ctrl, C('MOVE', 'GARRA_ABAJO'), 1000, 1300);
  sender.resolveAll(); await flush();
  feed(ctrl, NEUTRAL, 1400, 1700);
  assert.deepEqual(sender.calls, ['GARRA_ABAJO', 'STOP']);
});

test('toggle: una vez por transición y bloqueado con movimiento activo', async () => {
  const { sender, ctrl, events } = await armedAndNeutral();
  const luz = C('TOGGLE', 'LUZ');
  feed(ctrl, luz, 1000, 2000);
  sender.resolveAll(); await flush();
  feed(ctrl, luz, 2016, 3000);
  assert.deepEqual(sender.calls, ['LUZ']);
  feed(ctrl, NEUTRAL, 3016, 3300);
  feed(ctrl, luz, 3316, 3600);
  sender.resolveAll(); await flush();
  assert.deepEqual(sender.calls, ['LUZ', 'LUZ']);
  feed(ctrl, NEUTRAL, 3616, 3900);
  feed(ctrl, C('MOVE', 'GARRA_DERECHA'), 3916, 4200);
  sender.resolveAll(); await flush();
  // Con movimiento activo el toggle se ignora (pasar de garra a pinza requiere neutral; aquí se fuerza el candidato)
  feed(ctrl, luz, 4216, 4500);
  assert.deepEqual(sender.calls, ['LUZ', 'LUZ', 'GARRA_DERECHA']);
  assert.ok(events.some((e) => e.type === 'ignored' && e.symbol === 'LUZ'));
});

test('respuesta tardía tras DETENER se ignora', async () => {
  const { sender, ctrl, events } = await armedAndNeutral();
  feed(ctrl, C('MOVE', 'GRUA_ADELANTE'), 1000, 1300);
  ctrl.stop('botón DETENER');
  sender.resolveAll(); await flush();
  assert.equal(ctrl.getState().activeSymbol, null);
  assert.ok(events.some((e) => e.type === 'ignored' && e.symbol === 'GRUA_ADELANTE'));
});

test('error HTTP: pasa a ERROR, intenta DETENER y exige rearme manual', async () => {
  const { sender, ctrl } = await armedAndNeutral();
  feed(ctrl, C('MOVE', 'GRUA_DERECHA'), 1000, 1300);
  sender.rejectAll(); await flush();
  assert.equal(ctrl.getState().mode, STATES.ERROR);
  assert.deepEqual(sender.calls, ['GRUA_DERECHA', 'STOP']);
  feed(ctrl, NEUTRAL, 1400, 1700);
  feed(ctrl, C('MOVE', 'GRUA_DERECHA'), 1716, 2100);
  assert.deepEqual(sender.calls, ['GRUA_DERECHA', 'STOP']);
  ctrl.start(STATES.ARMADO); // rearme manual
  feed(ctrl, NEUTRAL, 2200, 2500);
  feed(ctrl, C('MOVE', 'GRUA_DERECHA'), 2516, 2800);
  assert.deepEqual(sender.calls, ['GRUA_DERECHA', 'STOP', 'GRUA_DERECHA']);
});

test('DETENER que falla deja el estado en ERROR (no se simula éxito)', async () => {
  const { ctrl, events } = await armedAndNeutral({ fail: true });
  await ctrl.stop('prueba sin red');
  assert.equal(ctrl.getState().mode, STATES.ERROR);
  assert.ok(events.some((e) => e.type === 'error'));
});

test('desarmar con movimiento activo envía DETENER y queda DESARMADO', async () => {
  const { sender, ctrl } = await armedAndNeutral();
  feed(ctrl, C('MOVE', 'GARRA_IZQUIERDA'), 1000, 1300);
  sender.resolveAll(); await flush();
  await ctrl.disarm('cámara cerrada');
  assert.deepEqual(sender.calls, ['GARRA_IZQUIERDA', 'STOP']);
  assert.equal(ctrl.getState().mode, STATES.DESARMADO);
});

test('estado ENVIANDO mientras hay solicitud en vuelo', async () => {
  const { sender, ctrl } = await armedAndNeutral();
  feed(ctrl, C('MOVE', 'GRUA_DERECHA'), 1000, 1300);
  assert.equal(ctrl.getState().state, STATES.ENVIANDO);
  sender.resolveAll(); await flush();
  assert.equal(ctrl.getState().state, STATES.ARMADO);
});
