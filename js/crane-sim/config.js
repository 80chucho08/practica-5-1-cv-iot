// Configuración del simulador 3D de la excavadora "970". SIN dependencias (ni Three.js ni DOM):
// la usan el modelo (model.js), la cinemática pura (state.js) y las pruebas en Node.
//
// Sistema de coordenadas (1 unidad = 1 cm físico):
//   +X = frente del vehículo · +Y = arriba · +Z = derecha del operador (−Z = izquierda).
//   Origen = centro de la base, al nivel del suelo.
// Ángulos en grados en la configuración; la cinemática convierte a radianes.

// ===== Dimensiones físicas (cm), medidas del vehículo real =====
export const DIMS = Object.freeze({
  track: Object.freeze({ length: 6.5, height: 1.5, width: 1, innerGap: 2, wheelsPerTrack: 2, links: 46 }),
  chassis: Object.freeze({ length: 4.6, height: 0.8, width: 2, y: 0.35 }),
  turntable: Object.freeze({ diameter: 2, height: 0.18 }),
  upper: Object.freeze({
    length: 5.5, width: 4, height: 2,
    baseHeight: 0.3,          // franja gris oscura inferior de la carrocería
    rearRadius: 1.2,          // esquinas curvas del contrapeso
    frontDeckX: 0.9,          // desde aquí hacia el frente la carrocería baja a "cubierta" (soporte del brazo)
    deckHeight: 1.05          // altura de la cubierta frontal sobre la base de la carrocería
  }),
  cabin: Object.freeze({ length: 1.7, width: 1.2, height: 2.2, roof: 0.14 }),
  engineCover: Object.freeze({ length: 2, width: 1.4, height: 0.2 }),
  boom: Object.freeze({
    pivotDistance: 5,         // A (pie) → B (unión con el brazo secundario). PROVISIONAL (pendiente confirmar)
    kneeAt: 2.0,              // posición del codo a lo largo de A→B
    kneeRise: 1.3,            // cuánto se separa el codo de la línea A→B (perfil curvo característico)
    thicknessBase: 1.4, thicknessTip: 0.7, width: 0.7,
    footX: 1.55, footY: 1.45, footZ: 0.15  // pie del brazo en coordenadas de la carrocería (origen en la tornamesa)
  }),
  stick: Object.freeze({ pivotDistance: 3.2, totalLength: 4.5, thickness: 1, width: 0.5, cylinderAnchor: 3.5 }),
  bucket: Object.freeze({ depth: 2, height: 1.5, width: 2, teeth: 5, toothLength: 0.5 }),
  hydraulic: Object.freeze({ barrelDiameter: 0.4, rodDiameter: 0.2, barrelLength: 1.7 }),
  pin: Object.freeze({ diameter: 0.28 })
});

// ===== Perfil lateral del cucharón (cm, marco local del cucharón) =====
// Origen = pasador con el brazo secundario. +x = hacia los dientes. La boca abre hacia −y.
// Lo usan el modelo (geometría) y la cinemática (contacto con el piso), así siempre coinciden.
export const BUCKET_PROFILE = Object.freeze({
  // Concha: de la orilla de la boca junto al pasador, rodeando la espalda, hasta el labio de los dientes.
  shell: Object.freeze([
    [0.12, -0.42], [-0.12, -0.05], [-0.1, 0.38], [0.25, 0.78], [0.75, 0.95], [1.2, 0.82],
    [1.5, 0.45], [1.62, -0.05], [1.5, -0.5]
  ]),
  lip: Object.freeze([1.5, -0.5]),
  tip: Object.freeze([1.98, -0.62]),       // punta de los dientes (profundidad total ≈ 2 cm)
  cavity: Object.freeze([0.78, 0.22])      // donde se acomoda lo que carga
});

// ===== Colores y materiales (MeshStandardMaterial) =====
export const MATERIALS = Object.freeze({
  body: Object.freeze({ color: '#C38A21', metalness: 0.35, roughness: 0.45 }),
  track: Object.freeze({ color: '#242424', metalness: 0.10, roughness: 0.90 }),
  wheel: Object.freeze({ color: '#303030', metalness: 0.20, roughness: 0.75 }),
  chassis: Object.freeze({ color: '#303030', metalness: 0.30, roughness: 0.65 }),
  bucket: Object.freeze({ color: '#42464B', metalness: 0.65, roughness: 0.45 }),
  cabin: Object.freeze({ color: '#BFC0B9', metalness: 0.25, roughness: 0.40 }),
  window: Object.freeze({ color: '#20292E', metalness: 0.20, roughness: 0.15 }),
  cabinRoof: Object.freeze({ color: '#353535', metalness: 0.25, roughness: 0.65 }),
  barrel: Object.freeze({ color: '#42464B', metalness: 0.65, roughness: 0.45 }),
  rod: Object.freeze({ color: '#A6A9AD', metalness: 0.90, roughness: 0.20 }),
  pin: Object.freeze({ color: '#A6A9AD', metalness: 0.90, roughness: 0.25 }),
  engineCover: Object.freeze({ color: '#303030', metalness: 0.30, roughness: 0.65 }),
  railing: Object.freeze({ color: '#242424', metalness: 0.30, roughness: 0.65 }),
  decal: Object.freeze({ color: '#151515', metalness: 0.00, roughness: 0.80 }),
  lamp: Object.freeze({ color: '#fff3c4', emissive: '#ffd970' })
});

// ===== Cinemática y límites =====
export const KINEMATICS = Object.freeze({
  swingLimitDeg: 90,          // giro total 180°: ±90° respecto al frente del tren de orugas
  swingRateDeg: 45,           // °/s
  turnRateDeg: 40,            // °/s: giro de todo el vehículo con las orugas (sin límite)
  driveSpeed: 3,              // cm/s
  driveLimit: 22,             // |x| y |z| máximos del centro del vehículo (cm) dentro del piso
  stickMinDeg: -140,          // brazo secundario recogido (respecto al brazo principal)
  stickMaxDeg: -55,           // brazo secundario extendido
  stickRestDeg: -105,
  stickRateDeg: 35,
  boomTopDeg: 52,             // brazo principal arriba (pose de las fotos ≈ 50°)
  boomMinDeg: -30,            // límite inferior al resolver el contacto con el suelo
  groundClearance: 0.06,      // separación del punto más bajo del cucharón con el piso
  bucketOpenDeg: -15,         // cucharón abierto para excavar (respecto al brazo secundario)
  bucketCurledDeg: -100,      // cucharón recogido (cargando)
  bucketDumpDeg: 15,          // cucharón vaciando
  bucketRestDeg: -35,
  cycleSeconds: 2.6,          // duración de un ciclo de "recoger" o "dejar"
  smoothing: 9                // 1/s: qué tan rápido la pose real sigue a la pose objetivo
});

// Ciclos de la garra (fracción de 0 a 1 del ciclo). Los eventos ocurren una vez por ciclo.
export const CYCLES = Object.freeze({
  // RECOGER (garra arriba): baja abierto → cierra en el piso (toma) → sube cargando → repite.
  recoger: Object.freeze({ descendEnd: 0.28, actionEnd: 0.42, eventAt: 0.36, event: 'grab' }),
  // DEJAR (garra abajo): baja cargando → abre en el piso (suelta) → sube y vuelve a recoger el cucharón → repite.
  dejar: Object.freeze({ descendEnd: 0.42, actionEnd: 0.58, eventAt: 0.52, event: 'release' })
});

// ===== Símbolo del controlador (config.js de la app) → acción del simulador =====
// Cambiar aquí si el movimiento físico de un motor es otro; el resto del módulo no cambia.
export const SYMBOL_ACTIONS = Object.freeze({
  // Mano izquierda: desplazamiento con las orugas (todo el vehículo).
  GRUA_IZQUIERDA: Object.freeze({ kind: 'turn', dir: +1, label: 'Girando el vehículo a la izquierda' }),
  GRUA_DERECHA: Object.freeze({ kind: 'turn', dir: -1, label: 'Girando el vehículo a la derecha' }),
  GRUA_ADELANTE: Object.freeze({ kind: 'drive', dir: +1, label: 'Avanzando' }),
  GRUA_ATRAS: Object.freeze({ kind: 'drive', dir: -1, label: 'Retrocediendo' }),
  // Mano derecha: mecanismos.
  GARRA_IZQUIERDA: Object.freeze({ kind: 'swing', dir: +1, label: 'Cabina girando a la izquierda' }),
  GARRA_DERECHA: Object.freeze({ kind: 'swing', dir: -1, label: 'Cabina girando a la derecha' }),
  GARRA_ARRIBA: Object.freeze({ kind: 'cycle', cycle: 'recoger', label: 'Garra arriba · recogiendo' }),
  GARRA_ABAJO: Object.freeze({ kind: 'cycle', cycle: 'dejar', label: 'Garra abajo · dejando' })
  // 'stick' (recoger/extender el brazo secundario) existe en state.js pero el vehículo real no tiene ese
  // motor, así que no se asigna a ningún comando.
});

// ===== Escena =====
export const SCENE = Object.freeze({
  floorSize: 60,              // cm por lado
  gridDivisions: 30,          // celdas de 2 cm
  box: Object.freeze({ size: 1.2, grabRadius: 1.5, colors: Object.freeze(['#b5835a', '#c0453a', '#3a78c0', '#4f9a52', '#8a5cc0']) }),
  initialBoxes: Object.freeze([
    Object.freeze({ angleDeg: -55, radius: 6.2 }),
    Object.freeze({ angleDeg: -15, radius: 6.6 }),
    Object.freeze({ angleDeg: 25, radius: 6.0 }),
    Object.freeze({ angleDeg: 65, radius: 6.4 })
  ]),
  camera: Object.freeze({ fov: 38, position: Object.freeze([13, 9, -19]), target: Object.freeze([2.5, 2.6, 0]) }), // lado de la cabina, como en las fotos
  maxPixelRatio: 1.75,
  shadows: true
});
