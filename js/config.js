// Configuración central de la práctica 5.1. SIN SECRETOS: aquí no van tokens, contraseñas ni claves.
// Los contratos REST/WSS salen del backend real (vehiculo_iot_api, versión 1.2.0) y del
// config.js de CONTROL; se confirman en Swagger con las instancias encendidas (fase 6).

// ===== MediaPipe (versiones fijadas: el bundle y el WASM deben ser de la misma versión) =====
export const MEDIAPIPE_VERSION = '1.2.3';
export const MEDIAPIPE = Object.freeze({
  bundle: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/vision_bundle.mjs`,
  wasm: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`,
  // Modelo oficial Hand Landmarker (float16, versión 1).
  model: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
  numHands: 2,
  minHandDetectionConfidence: 0.6,
  minHandPresenceConfidence: 0.6,
  minTrackingConfidence: 0.5
});

// ===== Backend existente (no se modifica; solo se consume) =====
export const API_BASE = 'https://vehiculo-iot-itp.duckdns.org';
// La unidad NO es fija: sale de las unidades visibles para la cuenta (la API responde 404 por una ajena).
export const wsUrl = (idVehiculo) => `${API_BASE.replace(/^http/, 'ws')}/ws/vehiculos/${encodeURIComponent(idVehiculo)}`;
const v = (id) => `/api/vehiculos/${encodeURIComponent(id)}`;
export const ROUTES = Object.freeze({
  apiHealth: '/',
  dbHealth: '/health/db',
  login: '/api/auth/login',
  renew: '/api/auth/renovar',
  logout: '/api/auth/logout',
  wsTicket: '/api/ws/ticket',
  myVehicles: '/api/mis-vehiculos',       // comprador: solo sus unidades
  allVehicles: '/api/vehiculos',          // admin
  catalog: (idVehiculo) => `${v(idVehiculo)}/comandos`,
  execute: (idVehiculo, idComando) => `${v(idVehiculo)}/comandos/${encodeURIComponent(idComando)}/ejecutar`,
  stop: (idVehiculo) => `${v(idVehiculo)}/detener`
});
export const VEHICLE_KEY = 'cv-iot-unidad'; // última unidad elegida (sessionStorage)
export const REQUEST_TIMEOUT_MS = 8000;
// El backend espera el ACK del firmware hasta 3 s (enviar_comando_y_esperar_ack): DETENER debe esperar más,
// o el navegador abortaría y marcaría ERROR aunque el firmware sí haya apagado las salidas.
export const STOP_TIMEOUT_MS = 4500;
export const HEALTH_INTERVAL_MS = 30000;
export const SESSION_KEY = 'cv-iot-sesion';     // sessionStorage: se borra al cerrar la pestaña
export const RENEW_BEFORE_MS = 5 * 60 * 1000;  // renovar el token (30 min) cuando falten 5 min
// Reconexión WSS: espera creciente con límite. Nunca reenvía comandos al reconectar.
export const WS_RECONNECT = Object.freeze({ baseMs: 1000, maxMs: 15000, maxAttempts: 6 });
// Eventos WSS que publica el backend (tipos tomados del código de la API; los demás se descartan).
export const WS_EVENT_TYPES = Object.freeze([
  'estado_inicial', 'dispositivo_estado', 'estado_actualizado', 'comando_individual', 'comando_individual_completado',
  'comando_demo', 'demo_iniciada', 'demo_completada', 'demo_cancelada', 'demo_error', 'reserva_finalizada', 'error'
]);

// ===== Símbolos gestuales → código del catálogo real (firmware wifi_excavadora) =====
// tipo 'sostenido': el motor sigue hasta DETENER; 'toggle': pulso único.
// El id_comando real se obtiene del catálogo (GET catalog) en la fase 7; aquí solo el código.
export const SYMBOLS = Object.freeze({
  GRUA_IZQUIERDA: Object.freeze({ codigo: 4, tipo: 'sostenido', etiqueta: 'Grúa: girar a la izquierda' }),
  GRUA_DERECHA: Object.freeze({ codigo: 2, tipo: 'sostenido', etiqueta: 'Grúa: girar a la derecha' }),
  GRUA_ADELANTE: Object.freeze({ codigo: 12, tipo: 'sostenido', etiqueta: 'Grúa: adelante' }),
  GRUA_ATRAS: Object.freeze({ codigo: 10, tipo: 'sostenido', etiqueta: 'Grúa: atrás' }),
  GARRA_IZQUIERDA: Object.freeze({ codigo: 11, tipo: 'sostenido', etiqueta: 'Garra: izquierda' }),
  GARRA_DERECHA: Object.freeze({ codigo: 9, tipo: 'sostenido', etiqueta: 'Garra: derecha' }),
  GARRA_ARRIBA: Object.freeze({ codigo: 1, tipo: 'sostenido', etiqueta: 'Garra: arriba' }),
  GARRA_ABAJO: Object.freeze({ codigo: 3, tipo: 'sostenido', etiqueta: 'Garra: abajo' }),
  LUZ: Object.freeze({ codigo: 8, tipo: 'toggle', etiqueta: 'Luz (alternar)' }),
  DETENER: Object.freeze({ codigo: 0, tipo: 'stop', etiqueta: 'DETENER (APAGAR_TODO)' })
});

// Mano izquierda = desplazamiento (grúa). Mano derecha = mecanismos (garra y luz).
// Clave: gesto de gesture-engine → símbolo. Los gestos no listados no generan comando.
export const GESTURE_MAP = Object.freeze({
  Left: Object.freeze({
    TILT_LEFT: 'GRUA_IZQUIERDA',
    TILT_RIGHT: 'GRUA_DERECHA',
    POINT_UP: 'GRUA_ADELANTE',
    VICTORY: 'GRUA_ATRAS'
  }),
  Right: Object.freeze({
    TILT_LEFT: 'GARRA_IZQUIERDA',
    TILT_RIGHT: 'GARRA_DERECHA',
    POINT_UP: 'GARRA_ARRIBA',
    POINT_DOWN: 'GARRA_ABAJO',
    PINCH: 'LUZ'
  })
});

// ===== Umbrales geométricos (ajustables; se documentan en el README) =====
export const GESTURE_CONFIG = Object.freeze({
  // Inclinación del vector muñeca(0)→MCP medio(9) respecto a la vertical, en grados.
  // Zona muerta: |θ| < tiltEnterDeg es neutral. Histéresis: ya inclinada, sale al bajar de tiltExitDeg.
  tiltEnterDeg: 25,
  tiltExitDeg: 15,
  tiltMaxDeg: 70,              // más inclinada que esto = mano invertida/de lado → ambigua
  maxCalibrationOffsetDeg: 20, // la calibración se rechaza si la mano "neutral" está más inclinada
  // Curvatura de dedo: suma de quiebres en PIP y DIP (0° = recto, ~150° = puño).
  fingerExtendedMaxDeg: 50,
  fingerFoldedMinDeg: 110,
  // Pinza: distancia 4–8 / longitud de palma 0–9.
  pinchEnter: 0.28,
  pinchExit: 0.40,
  // Dirección del índice (vector 5→8) para POINT_UP / POINT_DOWN: tolerancia respecto a la vertical.
  pointConeDeg: 40,
  // Mano demasiado pequeña (lejos de la cámara): palma normalizada mínima.
  minPalmLength: 0.06
});

// ===== Filtro temporal y seguridad (valores iniciales ajustables) =====
export const CONTROL_CONFIG = Object.freeze({
  stableMs: 250,          // un gesto debe mantenerse este tiempo para aceptarse
  lossMs: 200,            // pérdida de mano / ambigüedad / conflicto sostenidos → DETENER
  stopBetweenDirections: true, // cambio de dirección = DETENER y luego el nuevo movimiento
  requireNeutralAfterStop: true, // tras DETENER no se reanuda hasta ver ambas manos en neutral
  localLatencyMs: 120     // latencia simulada en modo local
});

export const CALIBRATION_MS = 2000;
export const LOG_MAX_LINES = 120;

export const CREDITS = Object.freeze({
  autor: 'Navarro Carbajal Jesus Alfonso',
  matricula: '22200964',
  practica: 'Práctica 5.1 · Visión por computadora para IoT',
  anio: 2026
});
