import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GESTURE_CONFIG } from '../js/config.js';
import { classifyHand, computeMetrics, calibrate, resolveHandedness } from '../js/gesture-engine.js';
import { syntheticHand } from './helpers/synthetic-hand.js';

const ASPECT = 16 / 9;
const cls = (opts, ctx = {}) => classifyHand(syntheticHand({ aspect: ASPECT, ...opts }), opts.hand ?? 'Right', GESTURE_CONFIG, { aspect: ASPECT, ...ctx });
const FOLDED3 = { middle: 'folded', ring: 'folded', pinky: 'folded' };

test('geometría: palma 0–9 e inclinación se recuperan con aspecto 16:9', () => {
  const m = computeMetrics(syntheticHand({ tilt: 30, palm: 0.2, aspect: ASPECT }), ASPECT);
  assert.ok(Math.abs(m.palmLength - 0.2) < 1e-9);
  assert.ok(Math.abs(m.tiltDeg - 30) < 1e-6);
  for (const curl of Object.values(m.curls)) assert.ok(curl < 1e-6);
});

test('mano abierta vertical = NEUTRAL en ambas manos', () => {
  assert.equal(cls({ hand: 'Left' }).gesture, 'NEUTRAL');
  assert.equal(cls({ hand: 'Right' }).gesture, 'NEUTRAL');
});

test('inclinación: izquierda/derecha y zona muerta', () => {
  assert.equal(cls({ tilt: -35 }).gesture, 'TILT_LEFT');
  assert.equal(cls({ tilt: 35 }).gesture, 'TILT_RIGHT');
  assert.equal(cls({ tilt: 20 }).gesture, 'NEUTRAL');
  assert.equal(cls({ tilt: -20 }).gesture, 'NEUTRAL');
});

test('histéresis de inclinación', () => {
  assert.equal(cls({ tilt: 20 }, { prev: 'TILT_RIGHT' }).gesture, 'TILT_RIGHT');
  assert.equal(cls({ tilt: 10 }, { prev: 'TILT_RIGHT' }).gesture, 'NEUTRAL');
  assert.equal(cls({ tilt: -20 }, { prev: 'TILT_LEFT' }).gesture, 'TILT_LEFT');
  assert.equal(cls({ tilt: 20 }, { prev: 'TILT_LEFT' }).gesture, 'NEUTRAL');
});

test('calibración: el desplazamiento neutral se resta', () => {
  assert.equal(cls({ tilt: 30 }).gesture, 'TILT_RIGHT');
  assert.equal(cls({ tilt: 30 }, { tiltOffsetDeg: 15 }).gesture, 'NEUTRAL');
});

test('mano invertida o de lado = AMBIGUOUS', () => {
  assert.equal(cls({ tilt: 180 }).gesture, 'AMBIGUOUS');
  assert.equal(cls({ tilt: -90 }).gesture, 'AMBIGUOUS');
});

test('puño', () => {
  assert.equal(cls({ fingers: { index: 'folded', ...FOLDED3 } }).gesture, 'FIST');
});

test('índice arriba / abajo / de lado', () => {
  assert.equal(cls({ fingers: FOLDED3 }).gesture, 'POINT_UP');
  assert.equal(cls({ fingers: FOLDED3, indexDir: 180 }).gesture, 'POINT_DOWN');
  assert.equal(cls({ fingers: FOLDED3, indexDir: 90 }).gesture, 'AMBIGUOUS');
});

test('V (índice y medio)', () => {
  assert.equal(cls({ fingers: { ring: 'folded', pinky: 'folded' } }).gesture, 'VICTORY');
});

test('pinza 4–8 normalizada por la palma, con histéresis', () => {
  assert.equal(cls({ pinch: true, pinchGap: 0.1 }).gesture, 'PINCH');
  // 0.33 está entre pinchEnter (0.28) y pinchExit (0.40)
  assert.equal(cls({ pinch: true, pinchGap: 0.33 }).gesture, 'NEUTRAL');
  assert.equal(cls({ pinch: true, pinchGap: 0.33 }, { prev: 'PINCH' }).gesture, 'PINCH');
  assert.equal(cls({ pinch: true, pinchGap: 0.5 }, { prev: 'PINCH' }).gesture, 'NEUTRAL');
});

test('la pinza no depende de la escala (mano cerca o lejos)', () => {
  assert.equal(cls({ pinch: true, palm: 0.1 }).gesture, 'PINCH');
  assert.equal(cls({ pinch: true, palm: 0.35 }).gesture, 'PINCH');
});

test('combinación no reconocida y datos inválidos = AMBIGUOUS', () => {
  assert.equal(cls({ fingers: { index: 'folded', middle: 'folded' } }).gesture, 'AMBIGUOUS');
  assert.equal(classifyHand([], 'Right', GESTURE_CONFIG).gesture, 'AMBIGUOUS');
  assert.equal(classifyHand(null, 'Right', GESTURE_CONFIG).gesture, 'AMBIGUOUS');
  const bad = syntheticHand(); bad[5] = { x: NaN, y: 0 };
  assert.equal(classifyHand(bad, 'Right', GESTURE_CONFIG).gesture, 'AMBIGUOUS');
});

test('mano demasiado lejos = AMBIGUOUS', () => {
  assert.equal(cls({ palm: 0.03 }).gesture, 'AMBIGUOUS');
});

test('robustez ante ruido pequeño de landmarks', () => {
  for (let seed = 1; seed <= 20; seed += 1) {
    assert.equal(cls({ tilt: 40, noise: 0.004, seed }).gesture, 'TILT_RIGHT');
    assert.equal(cls({ fingers: { index: 'folded', ...FOLDED3 }, noise: 0.004, seed }).gesture, 'FIST');
  }
});

test('score heurístico separado de la lateralidad', () => {
  const r = cls({});
  assert.equal(r.heuristicScore, 1);
  assert.equal(r.hand, 'Right');
});

test('lateralidad: resolveHandedness', () => {
  assert.equal(resolveHandedness('Left'), 'Left');
  assert.equal(resolveHandedness('Left', true), 'Right');
  assert.equal(resolveHandedness('Right', true), 'Left');
  assert.equal(resolveHandedness('X'), null);
});

test('calibración detecta etiquetas invertidas y el neutral de cada mano', () => {
  const frame = (swap, tl, tr) => ({
    hands: [
      { label: swap ? 'Right' : 'Left', landmarks: syntheticHand({ hand: 'Left', tilt: tl, cx: 0.7, aspect: ASPECT }) },
      { label: swap ? 'Left' : 'Right', landmarks: syntheticHand({ hand: 'Right', tilt: tr, cx: 0.3, aspect: ASPECT }) }
    ]
  });
  const ok = calibrate([frame(false, 6, -4), frame(false, 8, -6)], ASPECT);
  assert.equal(ok.ok, true);
  assert.equal(ok.handednessInverted, false);
  assert.ok(Math.abs(ok.Left.tiltOffsetDeg - 7) < 1e-6);
  assert.ok(Math.abs(ok.Right.tiltOffsetDeg + 5) < 1e-6);
  const inv = calibrate([frame(true, 6, -4)], ASPECT);
  assert.equal(inv.handednessInverted, true);
  assert.ok(Math.abs(inv.Left.tiltOffsetDeg - 6) < 1e-6);
  assert.equal(calibrate([{ hands: [] }], ASPECT).ok, false);
});
