# Pruebas funcionales obligatorias (12.1 – 12.6)

Condiciones: vehículo **desconectado** (sin ESP8266), API y RDS encendidas, sesión iniciada en la app,
unidad elegida, WSS conectado. Con el vehículo desconectado la respuesta esperada de la API es
`HTTP 200 · entregado_a_observadores`: el comando llega a los observadores WSS, **no** a un motor.

## Preparar el cliente WSS independiente (Postman)

1. Swagger (`https://vehiculo-iot-itp.duckdns.org/docs`) → **Authorize** con el token de `POST /api/auth/login`.
2. `POST /api/ws/ticket` con `{"id_vehiculo": N}` → copiar `ticket` (vence en 30 s, un solo uso).
3. Postman → **New → WebSocket** → `wss://vehiculo-iot-itp.duckdns.org/ws/vehiculos/N?ticket=TICKET` → **Connect**.
4. Debe llegar `estado_inicial`. Dejar Postman abierto durante todas las pruebas.

## Prueba A · detección local (12.1)

Modo local activado, envío deshabilitado.

| # | Paso | Esperado |
|---|---|---|
| A1 | Iniciar cámara, ambas manos en cuadro | 21 puntos y conexiones en cada mano; fps visible |
| A2 | Activar «Índices 0–20» | se ven los números 0–20 en cada mano |
| A3 | Levantar solo la mano izquierda | etiqueta «Izquierda» sobre esa mano |
| A4 | Desactivar «Espejo» y repetir A3 | la etiqueta sigue a la misma mano real |
| A5 | Calibrar con ambas manos abiertas | consola: «Calibración OK … lateralidad …» |

## Prueba B · cada gesto contra la API real (12.2)

Desactivar modo local → **Habilitar envío** → ambas manos en neutral → gesto ~1 s → volver a neutral.
Registrar para cada fila: respuesta HTTP y `id_solicitud` (consola de la app) y los eventos en Postman.

| # | Gesto | Comando / código | HTTP esperado | Eventos WSS esperados en Postman |
|---|---|---|---|---|
| B1 | Izq. inclinada a la izquierda | Grúa girar izq. / 4 | 200 entregado_a_observadores | `comando_individual` (código 4) + `comando_individual_completado` mismo id |
| B2 | Izq. inclinada a la derecha | Grúa girar der. / 2 | 200 | ídem, código 2 |
| B3 | Izq. índice arriba | Grúa adelante / 12 | 200 | ídem, código 12 |
| B4 | Izq. V | Grúa atrás / 10 | 200 | ídem, código 10 |
| B5 | Der. inclinada a la izquierda | Garra izq. / 11 | 200 | ídem, código 11 |
| B6 | Der. inclinada a la derecha | Garra der. / 9 | 200 | ídem, código 9 |
| B7 | Der. índice arriba | Garra arriba / 1 | 200 | ídem, código 1 |
| B8 | Der. índice abajo | Garra abajo / 3 | 200 | ídem, código 3 |
| B9 | Der. pinza | Luz / 8 | 200 | ídem, código 8 |
| B10 | Ambos puños | DETENER / 0 | 200 | `comando_individual` APAGAR_TODO código 0 + completado |

Al volver a neutral tras B1–B8 también debe salir un DETENER (movimiento sostenido): se registra como parte de la fila.

## Prueba C · seguridad del gesto (12.3)

| # | Paso | Esperado |
|---|---|---|
| C1 | Con B1 activo, pasar directo a B2 | DETENER y luego código 2, en ese orden; sin peticiones repetidas |
| C2 | Con un movimiento activo, sacar una mano del cuadro | a ~200 ms: DETENER; al volver la mano no se reanuda hasta neutral |
| C3 | Con un movimiento activo, cerrar cámara | DETENER y estado DESARMADO |
| C4 | Ambos puños con un movimiento activo | DETENER inmediato, una sola petición |
| C5 | Mantener un gesto 10 s | una sola petición en la consola y en Postman (sin ráfagas) |
| C6 | Gesto en ambas manos a la vez (p. ej. izq. inclinada + der. índice arriba) | conflicto → DETENER |

## Prueba D · fallos de comunicación (12.4)

| # | Paso | Esperado |
|---|---|---|
| D1 | Armado y con movimiento activo → **Simular caída WSS** | estado ERROR, intento de DETENER por REST, WSS reconecta solo, el envío **no** se rehabilita; hay que pulsar Habilitar envío |
| D2 | DevTools → Network → *Block request URL* `*ejecutar*` → hacer un gesto | error de red → ERROR + DETENER; no se reintenta el comando |
| D3 | DevTools → Network → **Offline** con movimiento activo | ERROR; DETENER falla y la consola dice que **no** se puede afirmar que se detuvo |
| D4 | Volver a Online / quitar el bloqueo | WSS reconecta; nada se reenvía; rearme manual |

Quitar los bloqueos de DevTools al terminar.

## Prueba E · interfaz y publicación (12.5)

| # | Paso | Esperado |
|---|---|---|
| E1 | Escritorio: revisar diseño, foco con Tab, DETENER con Esc | foco visible; Esc detiene |
| E2 | DevTools → modo dispositivo (móvil) | video y canvas alineados; DETENER fijo abajo |
| E3 | Denegar el permiso de cámara | mensaje claro, sin errores ocultos |
| E4 | (Fase 9) URL HTTPS de Vercel | cámara, API, WSS y RDS en verde; consola sin errores ni *mixed content* |

## Tabla de resultados (12.6)

| Prueba | Esperado | Observado | Aprobado/Fallido | Evidencia (captura) |
|---|---|---|---|---|
| A1 | | | | |
| … | | | | |
