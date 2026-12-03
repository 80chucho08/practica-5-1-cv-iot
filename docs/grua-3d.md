# Simulación 3D de la excavadora 970

Panel a la derecha de la cámara que reproduce, con un modelo 3D hecho en Three.js, los comandos que el
controlador acepta en **modo local**. Es solo visual: no llama a la API, no abre WSS y no cambia la lógica de
sesión ni el envío real.

- Visible solo con **Modo local** activo. Al desactivarlo, el panel se oculta, la cámara ocupa todo el ancho
  y la simulación se pausa (no consume GPU).
- Three.js se carga **de forma diferida** la primera vez que se muestra el panel.
- El modelo es procedural (sin `.glb`) y está construido con las medidas reales del vehículo (1 unidad = 1 cm).

## Archivos

```
js/crane-sim/
├── config.js   Medidas (cm), colores/materiales, límites, ciclos, mapa símbolo → acción, escena. SIN dependencias.
├── state.js    Cinemática PURA (sin Three.js ni DOM): giro, avance, brazo, ciclos de garra, contacto con el piso.
├── model.js    Geometría procedural de la excavadora (orugas, cabina, brazos, cucharón, pistones…).
├── physics.js  Empuje PURO de cajas (contacto con la excavadora y entre cajas).
├── scene.js    Renderer, cámara orbitable, piso con cuadrícula, cajas, tomar/soltar, HUD y bucle de animación.
└── index.js    API pública del módulo.
js/crane-panel.js   Adaptador de ESTA app: controlador → simulación (solo en modo local) y botones del panel.
css/crane-sim.css   Estilos del visor y del HUD (reutilizables).
tests/crane-state.test.js   Pruebas de la cinemática (límites, ciclos, piso).
tests/crane-physics.test.js Pruebas del empuje de cajas.
```

Dependencias en una sola dirección: `crane-panel.js` → `crane-sim/index.js` → `scene.js` → `model.js` y
`state.js` → `config.js`. El simulador **no** importa nada de la app (ni gestos, ni REST, ni WSS): recibe
símbolos (`GRUA_IZQUIERDA`, `GARRA_ARRIBA`, …).

## Comandos → movimientos

Confirmado con el vehículo real:

| Mano · gesto | Símbolo (código) | Movimiento 3D | Límite |
|---|---|---|---|
| Izq. · inclinada a la izquierda / derecha | `GRUA_IZQUIERDA` (4) / `GRUA_DERECHA` (2) | Gira **todo el vehículo** con las orugas (una avanza y la otra retrocede) | Sin límite |
| Izq. · índice arriba / V | `GRUA_ADELANTE` (12) / `GRUA_ATRAS` (10) | Avanza o retrocede en la dirección de las orugas | Orilla del piso (±22 cm) |
| Der. · inclinada a la izquierda / derecha | `GARRA_IZQUIERDA` (11) / `GARRA_DERECHA` (9) | Gira la **cabina** sobre la tornamesa | ±90° (180° en total) |
| Der. · índice arriba | `GARRA_ARRIBA` (1) | Ciclo **recoger**: baja abierto → cierra en el piso → sube cargando → repite | Sin límite (mientras se mantenga) |
| Der. · índice abajo | `GARRA_ABAJO` (3) | Ciclo **dejar**: baja cargando → abre en el piso (suelta) → sube → repite | Sin límite (mientras se mantenga) |
| Der. · pinza | `LUZ` (8) | Enciende o apaga el faro de la cabina | — |
| Ambas · puños / neutral | `DETENER` (0) / sin comando | Todo se congela en su posición actual | — |

El brazo secundario no tiene motor propio en el vehículo real: `state.js` conserva la acción `stick` por si
otra versión lo necesita, pero no está asignada a ningún comando.

**Cajas y material:** al cerrar el cucharón en el piso, si hay una caja a menos de 1.5 cm de la cavidad la
toma; si no, recoge "tierra". Al abrirlo en el piso suelta lo que lleve: la caja cae (sobre el piso o sobre otra
caja) y la tierra deja un montón (máximo 14 en escena).

**Empuje:** cualquier parte de la excavadora que toque una caja la aparta en el plano del piso:

| Pieza | Forma de contacto |
|---|---|
| Orugas y chasis | Caja orientada con el rumbo (6.5 × 4 cm, alto 1.5 cm) |
| Carrocería y cabina | Caja orientada con rumbo + giro de cabina (5.5 × 4 cm); por su altura solo toca cajas apiladas |
| Brazo principal y secundario | Esferas a lo largo de cada tramo |
| Cucharón | Esferas en su contorno, dientes y ambos lados; también la caja que va cargando |

Una caja empujada empuja a las de al lado; si sale de debajo de otra, la de arriba cae. Al girar, la caja rota
un poco sobre su eje. Mientras el cucharón baja a **recoger** sobre una caja, no la aparta (la deja entrar
para tomarla). Es una aproximación sin inercia ni fricción (`physics.js`): la caja se mueve solo mientras la
tocan.

## Cómo se conecta al controlador (`js/crane-panel.js`)

| Evento del controlador | Acción |
|---|---|
| `state` con `mode === LOCAL` | `sim.setActive(activeSymbol)`: el movimiento sostenido ACEPTADO por el canal local (o `null` → detener) |
| `state` con otro modo | `sim.setActive(null)` |
| `response` OK de `LUZ` en modo local | `sim.toggleLight()` |

Se usa `activeSymbol` (lo que el canal ya aceptó) y no la solicitud, así la simulación respeta las mismas reglas
de seguridad: filtro de 250 ms, DETENER entre cambios de dirección, puños, pérdida de manos, etc.

## API del módulo

```js
import { createCraneSim } from './crane-sim/index.js';

const sim = createCraneSim(contenedor, { theme: 'dark' }); // el contenedor necesita alto por CSS
sim.setActive('GRUA_IZQUIERDA'); // símbolo sostenido; null o sim.stop() = DETENER
sim.toggleLight();               // o sim.setLight(true)
sim.addBox(); sim.resetScene(); sim.resetView();
sim.setTheme('light');
sim.setVisible(false);           // pausa el render y detiene el movimiento
sim.on((e) => { /* { type: 'limit' | 'grab' | 'release', … } */ });
sim.status;                      // { action, headingDeg, swingDeg, x, z, carrying, lampOn, boxes, boxPositions }
sim.dispose();
```

La página debe declarar el import map **antes** de cualquier `<script type="module">`:

```html
<script type="importmap">
  { "imports": {
      "three": "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js",
      "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/" } }
</script>
<link rel="stylesheet" href="css/crane-sim.css">
```

Para pruebas manuales sin cámara: abrir `http://localhost:3000/?debug-grua` y usar `window.craneSim` desde la
consola del navegador (p. ej. `craneSim.setActive('GARRA_ARRIBA')`).

## Reutilizar en CONTROL (práctica 4.1)

1. Copiar `js/crane-sim/` y `css/crane-sim.css`, y agregar el import map de Three.js a la página.
2. Crear un contenedor con alto definido (p. ej. `min-height: 360px`).
3. Llamar a `sim.setActive(símbolo)` cuando CONTROL acepte un movimiento sostenido y `sim.stop()` en DETENER
   o al soltar el joystick/botón. Si CONTROL trabaja con códigos del catálogo, convertir código → símbolo con
   `SYMBOLS` (mismo `config.js` de esta práctica).
4. Para reflejar el vehículo REAL en vez del simulado, alimentar `setActive` desde los eventos WSS
   (`comando_individual` / `comando_individual_completado`) en lugar de desde la solicitud.

## Ajustes (`js/crane-sim/config.js`)

| Grupo | Qué controla |
|---|---|
| `DIMS` | Medidas del vehículo (cm). Las longitudes del brazo principal son **provisionales** (5 cm entre pivotes). |
| `MATERIALS` | Color, metalness y roughness de cada pieza. |
| `BUCKET_PROFILE` | Perfil lateral del cucharón: lo usan el modelo y el cálculo de contacto con el piso. |
| `KINEMATICS` | Límite de giro de la cabina, velocidad de giro con orugas y de avance, ángulos de las poses y duración del ciclo. |
| `CYCLES` | Fases de los ciclos recoger/dejar y el instante en que toma o suelta. |
| `SYMBOL_ACTIONS` | Qué hace cada comando en 3D. |
| `SCENE` | Tamaño del piso, cajas iniciales, cámara, sombras y resolución máxima. |

## Pendiente de confirmar con el vehículo real

- Medidas longitudinales del brazo principal (se usan 5 cm entre pivotes).
- Velocidades reales (giro con orugas 40°/s, cabina 45°/s, avance 3 cm/s): se ajustan en `KINEMATICS`.
