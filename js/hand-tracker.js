// Detector: MediaPipe Tasks Vision · Hand Landmarker en modo VIDEO con numHands: 2.
// Versión, WASM y modelo fijados en config.js. La inferencia ocurre localmente (WASM/WebGL).
import { MEDIAPIPE } from './config.js';

let vision = null;          // módulo importado dinámicamente (se carga una vez)
let landmarker = null;
let lastTimestamp = -1;
let delegateUsed = null;

/**
 * Carga el modelo. Intenta GPU y, si falla, CPU.
 * @param {(msg:string)=>void} [onProgress]
 */
export async function initHandTracker(onProgress = () => {}) {
  if (landmarker) return { delegate: delegateUsed };
  onProgress('Cargando MediaPipe Tasks Vision…');
  vision = vision ?? await import(MEDIAPIPE.bundle);
  const { FilesetResolver, HandLandmarker } = vision;
  onProgress('Cargando WASM…');
  const fileset = await FilesetResolver.forVisionTasks(MEDIAPIPE.wasm);
  const options = (delegate) => ({
    baseOptions: { modelAssetPath: MEDIAPIPE.model, delegate },
    runningMode: 'VIDEO',
    numHands: MEDIAPIPE.numHands,
    minHandDetectionConfidence: MEDIAPIPE.minHandDetectionConfidence,
    minHandPresenceConfidence: MEDIAPIPE.minHandPresenceConfidence,
    minTrackingConfidence: MEDIAPIPE.minTrackingConfidence
  });
  for (const delegate of ['GPU', 'CPU']) {
    try {
      onProgress(`Cargando modelo (${delegate})…`);
      landmarker = await HandLandmarker.createFromOptions(fileset, options(delegate));
      delegateUsed = delegate;
      lastTimestamp = -1;
      return { delegate };
    } catch (error) {
      if (delegate === 'CPU') throw new Error(`No se pudo cargar Hand Landmarker: ${error?.message ?? error}`);
    }
  }
  return { delegate: delegateUsed };
}

/** Conexiones oficiales entre los 21 puntos (para dibujar). */
export function handConnections() {
  return vision?.HandLandmarker?.HAND_CONNECTIONS ?? [];
}

export function isReady() { return landmarker !== null; }

/**
 * Detecta manos en el fotograma actual. El tiempo debe ser monotónico y creciente.
 * @returns {Array<{label:'Left'|'Right', score:number, landmarks:Array}>}
 */
export function detect(video, timestampMs) {
  if (!landmarker) return [];
  const ts = timestampMs <= lastTimestamp ? lastTimestamp + 1 : timestampMs;
  lastTimestamp = ts;
  const result = landmarker.detectForVideo(video, ts);
  const hands = [];
  (result?.landmarks ?? []).forEach((landmarks, i) => {
    const cat = result.handedness?.[i]?.[0];
    hands.push({ label: cat?.categoryName ?? '?', score: cat?.score ?? 0, landmarks });
  });
  return hands;
}

/** Libera el modelo (memoria WASM/GPU). */
export function closeHandTracker() {
  try { landmarker?.close(); } catch { /* ya cerrado */ }
  landmarker = null;
  lastTimestamp = -1;
}
