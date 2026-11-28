// Cámara: abre y libera el MediaStream. El video NUNCA sale del navegador (no se graba ni se transmite).

export class CameraError extends Error {
  constructor(message, kind) { super(message); this.name = 'CameraError'; this.kind = kind; }
}

/** Comprueba contexto seguro y soporte de getUserMedia. */
export function checkSupport() {
  if (!window.isSecureContext) return { ok: false, reason: 'La cámara requiere HTTPS o localhost (contexto seguro).' };
  if (!navigator.mediaDevices?.getUserMedia) return { ok: false, reason: 'Este navegador no soporta getUserMedia.' };
  return { ok: true, reason: '' };
}

const MENSAJES = {
  NotAllowedError: 'Permiso de cámara denegado. Autorízalo en el candado de la barra de direcciones.',
  NotFoundError: 'No se encontró ninguna cámara.',
  NotReadableError: 'La cámara está en uso por otra aplicación.',
  OverconstrainedError: 'La cámara no admite la configuración solicitada.',
  SecurityError: 'El navegador bloqueó la cámara por seguridad (origen no seguro).'
};

/**
 * Abre la cámara y la vincula al elemento <video>. Espera los metadatos (tamaño real).
 * @returns {Promise<{stream: MediaStream, width:number, height:number, label:string}>}
 */
export async function startCamera(video) {
  const support = checkSupport();
  if (!support.ok) throw new CameraError(support.reason, 'unsupported');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
  } catch (error) {
    throw new CameraError(MENSAJES[error?.name] ?? `No se pudo abrir la cámara: ${error?.message ?? error}`, error?.name ?? 'unknown');
  }
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  if (video.readyState < 1) {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new CameraError('La cámara no entregó metadatos a tiempo.', 'timeout')), 8000);
      video.addEventListener('loadedmetadata', () => { clearTimeout(t); resolve(); }, { once: true });
    }).catch((e) => { stopCamera(video); throw e; });
  }
  await video.play();
  const track = stream.getVideoTracks()[0];
  return { stream, width: video.videoWidth, height: video.videoHeight, label: track?.label ?? 'cámara' };
}

/** Detiene todos los tracks y desvincula el video. Idempotente. */
export function stopCamera(video) {
  const stream = video?.srcObject;
  if (stream && typeof stream.getTracks === 'function') stream.getTracks().forEach((t) => t.stop());
  if (video) { video.pause(); video.srcObject = null; }
}
