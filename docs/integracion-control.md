# Guía de integración futura con CONTROL

Esta práctica **no modifica CONTROL** (`vehiculo_iot_front/control-iot`). Este documento describe cómo
incorporar después el módulo de visión por computadora sin duplicar contratos ni lógica.

## 1. Qué se copia y qué no

| Módulo de esta práctica | En CONTROL | Motivo |
|---|---|---|
| `js/gesture-engine.js` | se copia tal cual → `assets/js/cv/gesture-engine.js` | puro: sin DOM ni red |
| `js/command-controller.js` | se copia tal cual → `assets/js/cv/command-controller.js` | puro: recibe un *sender* inyectado |
| `js/command-adapter.js` | se copia; se le inyecta el cliente de CONTROL | adapta símbolos → `id_comando` |
| `js/hand-tracker.js`, `js/camera.js` | se copian | sin dependencia del resto |
| `GESTURE_CONFIG`, `GESTURE_MAP`, `SYMBOLS`, `CONTROL_CONFIG`, `MEDIAPIPE` de `js/config.js` | se añaden a `assets/js/core/config.js` | una sola fuente de configuración |
| `js/api-client.js` | **no** se copia | CONTROL ya tiene `core/api.js` y `core/sesion.js` |
| `js/ws-client.js` | **no** se copia | CONTROL ya tiene `core/ws.js` (ticket, reconexión, 4401/4403) |
| `js/ui.js`, `js/app.js` | **no** se copian; se reescribe un `cv/main.js` | la interfaz de CONTROL es otra |

## 2. Adaptador con el cliente REST de CONTROL

```js
// assets/js/cv/main.js (CONTROL)
import { request } from '../core/api.js';
import { ROUTES, HTTP_METHODS } from '../core/config.js';
import { createRestSender, mapSymbolsToCatalog } from './command-adapter.js';
import { createCommandController, STATES } from './command-controller.js';
import { CONTROL_CONFIG, SYMBOLS } from '../core/config.js';

const catalogo = (await request(ROUTES.commands)).comandos.filter((c) => (c.tipo ?? 'fabrica') === 'fabrica');
const { map } = mapSymbolsToCatalog(SYMBOLS, catalogo);
const sender = createRestSender({
  execute: (id) => request(ROUTES.executeCommand(id), { method: HTTP_METHODS.executeCommand }),
  stop: () => request(ROUTES.stop, { method: HTTP_METHODS.stop }),
  catalogMap: map
});
const cv = createCommandController({ config: CONTROL_CONFIG, symbols: SYMBOLS, sender });
```

Así las rutas, la autenticación (token de `core/sesion.js`) y el manejo de errores siguen siendo los de CONTROL.

## 3. Selección exclusiva de fuente de control (joystick ↔ CV)

Solo una fuente puede mandar comandos a la vez. Propuesta:

```js
let fuente = 'joystick'; // 'joystick' | 'cv'
async function cambiarFuente(nueva) {
  if (nueva === fuente) return;
  await detener(`cambio de fuente ${fuente} → ${nueva}`); // detener() de control/commands.js: STOP obligatorio
  if (fuente === 'cv') cv.disarm('fuente cambiada a joystick');
  fuente = nueva;
  joystickHabilitado(nueva === 'joystick');            // deshabilitar eventos del joystick
  if (nueva === 'cv') cv.start(STATES.ARMADO);          // el CV arranca enclavado: exige neutral
}
```

Reglas:
1. Al cambiar de fuente siempre se envía DETENER y se espera su respuesta antes de habilitar la nueva.
2. El joystick ignora eventos mientras `fuente === 'cv'`, y el CV queda DESARMADO mientras `fuente === 'joystick'`.
3. El botón DETENER de CONTROL detiene ambas fuentes (llama a `cv.stop()` además de su `detener()`).
4. Un cierre del WSS de `core/ws.js` llama a `cv.fail('WSS desconectado')` (rearme manual).
5. Demos: si hay demo en curso, el CV no se arma (la API respondería 409).

## 4. Eventos WSS

CONTROL ya recibe `comando_individual` / `comando_individual_completado` en `core/ws.js`. Para el CV basta con
registrar el `id_solicitud` de cada respuesta (`registrarSolicitud` / `consumirSolicitud` de `control/commands.js`)
y mostrar la correlación; no se abre un segundo WSS.

## 5. Prueba local de los módulos (sin CONTROL)

```powershell
npm test
```

Ejecuta las pruebas del motor de gestos, del controlador, del adaptador y del cliente WSS con datos sintéticos.
Son las mismas que deberán pasar después de copiar los módulos.

## 6. Pendiente para la conexión física

Los movimientos del firmware son sostenidos (siguen hasta DETENER). Antes de operar el vehículo real con gestos
se requiere un **watchdog independiente en el dispositivo** (p. ej. apagar salidas si no llega un latido del
navegador en N ms). Sin él, una caída de red del navegador con el ESP conectado dejaría el último movimiento activo.
