# Práctica 5.1 · Visión por computadora para IoT

Aplicación web **independiente** (solo frontend, sin compilación) que detecta 21 puntos anatómicos por mano con
**MediaPipe Hand Landmarker**, interpreta gestos de **ambas manos** y los traduce a comandos del vehículo IoT
(grúa/excavadora) usando las APIs ya desplegadas en AWS (FastAPI en EC2 + RDS MySQL + WSS).

- No modifica la aplicación CONTROL (práctica 4.1), ni el backend ni RDS. No conecta hardware.
- El video se procesa **solo en el navegador**: no se graba ni se transmite.
- La validación termina en el **evento WSS**: una respuesta HTTP aceptada o un evento no son ejecución física.

## Estado por fases

| Fase | Contenido | Estado |
|---|---|---|
| 1 | Estructura modular, servidor local, README | Hecho |
| 2 | Cámara + Hand Landmarker (VIDEO, 2 manos), dibujo de 21 puntos | Hecho (falta probar con cámara real) |
| 3 | Motor de gestos puro + calibración + pruebas unitarias | Hecho |
| 4 | Filtro temporal, arbitraje y estados de seguridad + pruebas | Hecho |
| 5 | Interfaz completa, modo local simulado | Hecho |
| 6 | Verificación de contratos (OpenAPI desplegado v1.2.0) | Hecho; falta evidencia en Swagger/Postman |
| 7 | Cliente REST (login, unidades, catálogo, ejecutar, DETENER) y cliente WSS | Hecho |
| 8 | Pruebas funcionales A–E con Postman como cliente WSS ([docs/pruebas-funcionales.md](docs/pruebas-funcionales.md)) | Ejecutadas; falta llenar la tabla de resultados |
| 9 | GitHub + Vercel + CORS del origen Vercel | Pendiente |
| 10 | Guía de integración con CONTROL ([docs/integracion-control.md](docs/integracion-control.md)), evidencias, PDF | Guía hecha; evidencias y PDF pendientes |
| 11 | Simulación 3D de la excavadora en modo local ([docs/grua-3d.md](docs/grua-3d.md)) | Hecho; movimientos confirmados con el vehículo real |

## Estructura

```
practica-5-1-cv-iot/
├── index.html              Interfaz (Bootstrap 5.3.3 por CDN con SRI)
├── css/styles.css          Estilos propios: escenario video+canvas, indicadores, foco visible
├── css/crane-sim.css       Visor 3D y HUD de la simulación
├── assets/favicon.svg
├── js/
│   ├── app.js              Orquestador: cámara → detector → gestos → controlador → UI
│   ├── config.js           Contratos, versiones, mapa de gestos y umbrales (SIN secretos)
│   ├── camera.js           getUserMedia({video:true,audio:false}), liberar tracks
│   ├── hand-tracker.js     HandLandmarker (VIDEO, numHands 2), detectForVideo con tiempo monotónico
│   ├── gesture-engine.js   PURO: geometría de landmarks → gesto candidato; calibración
│   ├── command-controller.js PURO (sin DOM/red): filtro 250 ms, arbitraje, estados, DETENER
│   ├── api-client.js       Fetch + timeout + validación JSON: login, catálogo, ejecutar, DETENER, ticket, salud
│   ├── command-adapter.js  Símbolo gestual → id_comando real; sender REST inyectable (reutilizable en CONTROL)
│   ├── ws-client.js        WSS: ticket por intento, reconexión con límite, filtro por unidad y tipo
│   ├── ui.js               Solo DOM (textContent), dibujo en canvas
│   ├── crane-panel.js      Panel 3D: controlador → simulación, solo en modo local
│   ├── crane-sim/          Simulación 3D reutilizable (config, cinemática y empuje puros, modelo, escena)
│   └── theme.js            Tema claro/oscuro (switch en el header; preferencia en localStorage)
├── docs/integracion-control.md  Guía de integración futura con CONTROL
├── docs/grua-3d.md         Simulación 3D: movimientos, API del módulo, cómo reutilizarla
├── tests/                  node:test con landmarks sintéticos y WebSocket falso
├── servidor_local.py       Servidor estático en http://localhost:3000
└── package.json            Solo scripts (sin dependencias)
```

### Dependencias y versiones

| Recurso | Versión | Origen |
|---|---|---|
| `@mediapipe/tasks-vision` (bundle + WASM) | **1.2.3** (fijada, misma versión para ambos) | cdn.jsdelivr.net |
| Modelo `hand_landmarker.task` | float16 / 1 (oficial) | storage.googleapis.com/mediapipe-models |
| Bootstrap (solo CSS) | 5.3.3 con SRI | cdn.jsdelivr.net |
| Three.js (simulación 3D, import map) | **0.170.0** (fijada) | cdn.jsdelivr.net |
| Node.js (solo para pruebas) | ≥ 18 (probado en 22.14) | local |
| Python (solo servidor local) | ≥ 3.8 | local |

## Ejecutar en local

```powershell
python servidor_local.py 3000 localhost
```

Abrir `http://localhost:3000` en Chrome o Edge y autorizar la cámara. `localhost` es un contexto seguro
(la cámara funciona sin HTTPS) y el puerto 3000 es un origen que el CORS del backend ya autoriza.

Pruebas unitarias:

```powershell
npm test
```

## Flujo

```
Cámara → Hand Landmarker (21 pts × 2) → gesture-engine (gesto por mano)
       → combineHands (candidato de cuadro) → command-controller (filtro + arbitraje + estado)
       → sender (local simulado | REST real) → evento WSS
                                                   ↘ (solo modo local) simulación 3D de la excavadora
```

## Geometría de gestos

Puntos: 0 muñeca · 1–4 pulgar · 5–8 índice · 9–12 medio · 13–16 anular · 17–20 meñique.
Se trabaja en el marco del usuario (+x = derecha del usuario, +y = arriba) corrigiendo el aspecto del fotograma.

- **Inclinación**: ángulo del vector 0→9 respecto a la vertical, menos el neutral calibrado de esa mano.
- **Dedo extendido/flexionado**: curvatura = quiebre en PIP + quiebre en DIP (0° recto, ~150° puño).
- **Pinza**: distancia 4–8 dividida entre la longitud de palma 0–9 (independiente de la distancia a la cámara).
- **Dirección del índice**: ángulo del vector 5→8.

### Tabla de gestos (mano izquierda = desplazamiento, mano derecha = mecanismos)

| Mano | Gesto | Regla geométrica | Comando | Código |
|---|---|---|---|---|
| Izquierda | Abierta inclinada a la izquierda | 4 dedos extendidos, θ ≤ −25° | Grúa: girar izquierda | 4 |
| Izquierda | Abierta inclinada a la derecha | 4 dedos extendidos, θ ≥ 25° | Grúa: girar derecha | 2 |
| Izquierda | Índice arriba | solo índice extendido, 5→8 a ±40° de la vertical | Grúa: adelante | 12 |
| Izquierda | V | índice y medio extendidos, anular y meñique flexionados | Grúa: atrás | 10 |
| Derecha | Abierta inclinada a la izquierda | θ ≤ −25° | Garra: izquierda | 11 |
| Derecha | Abierta inclinada a la derecha | θ ≥ 25° | Garra: derecha | 9 |
| Derecha | Índice arriba | 5→8 a ±40° de arriba | Garra: arriba | 1 |
| Derecha | Índice abajo | 5→8 a ±40° de abajo | Garra: abajo | 3 |
| Derecha | Pinza (señal OK) | 4–8 / palma < 0.28; medio, anular y meñique extendidos | Luz (alternar) | 8 |
| Ambas | Puños | 4 dedos flexionados en ambas | **DETENER** | 0 |
| Ambas | Abiertas, |θ| < 25° | zona muerta | sin comando (detiene el activo) | — |

Los códigos 5, 6 y 7 (encender, sonido, velocidad ×2) no se asignan a gestos para evitar falsos positivos.

### Umbrales ajustables (`js/config.js`)

| Parámetro | Valor inicial | Uso |
|---|---|---|
| `tiltEnterDeg` / `tiltExitDeg` | 25° / 15° | zona muerta e histéresis de inclinación |
| `tiltMaxDeg` | 70° | más inclinada = mano invertida/de lado → ambigua |
| `fingerExtendedMaxDeg` / `fingerFoldedMinDeg` | 50° / 110° | estado de cada dedo (entre ambos = desconocido) |
| `pinchEnter` / `pinchExit` | 0.28 / 0.40 | pinza con histéresis |
| `pointConeDeg` | 40° | tolerancia de dirección del índice |
| `minPalmLength` | 0.06 | mano demasiado lejos → ambigua |
| `stableMs` | 250 ms | tiempo para aceptar un gesto |
| `lossMs` | 200 ms | pérdida / ambigüedad / conflicto → DETENER |

El “score heurístico” que se muestra es la fracción de dedos con estado claro; **no** es la confianza del
modelo. La confianza de lateralidad del modelo se muestra por separado.

## Estados y seguridad

`DESARMADO` (inicio) · `LOCAL` (envío simulado, sin red) · `ARMADO` (envío real) · `ENVIANDO` · `ERROR`.

- Inicia desarmado y en modo local. Tras habilitar, exige ver **ambas manos en neutral** antes del primer comando.
- Un comando se envía **una vez por transición estable**, nunca por fotograma. Un solo movimiento activo.
- **Ambos puños, botón DETENER o tecla Esc**: DETENER inmediato.
- Pérdida de una mano, gesto ambiguo o conflicto entre manos durante 200 ms: DETENER.
- Cambio de dirección: DETENER y después el nuevo movimiento.
- Tras DETENER no se reanuda hasta volver a neutral. Las respuestas tardías se ignoran.
- Error de envío: `ERROR`, intento de DETENER y rearme manual obligatorio.
- Cerrar cámara, ocultar la página o congelarse el ciclo de detección: desarma / DETENER.
- No se confía en el cierre de la página para detener hardware: una conexión física futura requiere un
  watchdog independiente en el dispositivo.

## Cómo verificar cada módulo (fases 1–5)

| Módulo | Verificación |
|---|---|
| `gesture-engine.js` | `npm test` (geometría, umbrales, histéresis, mano invertida, ruido, calibración) |
| `command-controller.js` | `npm test` (filtro 250 ms, sin ráfagas, puños, pérdida, conflicto, error, respuestas tardías) |
| `hand-tracker.js` + `camera.js` | Iniciar cámara: indicador Modelo “Listo (GPU/CPU)”, 21 puntos por mano, fps |
| Espejo y lateralidad | Levantar solo la mano izquierda: la etiqueta “Izquierda” debe seguirla con y sin espejo |
| Calibración | Botón Calibrar con ambas manos abiertas: consola muestra neutral por mano y lateralidad |
| Modo local | Habilitar envío → neutral → gesto 250 ms: consola “Solicitud … simulado (sin red)” una sola vez |
| Simulación 3D | En modo local, el panel derecho mueve la excavadora con el gesto; DETENER la congela; sin modo local el panel se oculta. `npm test` cubre la cinemática |
| `api-client.js` | Indicadores API/RDS: “Sin conexión” con la EC2 apagada; “En línea”/“Conectada” encendida |

## Seguridad (checklist)

- [x] Sin claves AWS/RDS, contraseñas ni tokens en el repositorio (`.gitignore` incluye `.env`, `*.local.txt`).
- [x] Video solo local; nada de imágenes a la nube.
- [x] Mensajes remotos con `textContent` (sin `innerHTML`).
- [x] Sin acceso directo a MySQL: solo la API.
- [ ] HTTPS/WSS desde Vercel y origen Vercel en CORS (fase 9).
- [x] Autenticación del backend: Bearer en sessionStorage + ticket WSS de un solo uso.
- [x] El envío real solo se habilita con sesión, catálogo, API y WSS en verde.

## Créditos

Navarro Carbajal Jesus Alfonso (22200964) · 2026. Detección: MediaPipe Hand Landmarker (Google, Apache 2.0).
