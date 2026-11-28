// Cliente WSS (fase 7). Contrato real del backend:
//   1) POST /api/ws/ticket {id_vehiculo} con Bearer → {ticket, vigencia_s: 30} (un solo uso).
//   2) wss://…/ws/vehiculos/{id}?ticket=… (rol observador por omisión). Rechazo: cierre 4401/4403.
//   3) Eventos: estado_inicial, dispositivo_estado, comando_individual, comando_individual_completado.
// Reglas que se implementarán: reconexión con espera creciente y límite (cada intento pide ticket nuevo),
// filtrar por id_vehiculo y tipo, correlacionar por id_solicitud, NUNCA reenviar comandos al reconectar,
// y avisar al controlador para desarmar ante cierre o error.

export const WS_STATUS = Object.freeze({
  DESCONECTADO: 'desconectado', CONECTANDO: 'conectando', CONECTADO: 'conectado', ERROR: 'error'
});

/** Marcador de la fase 7: la conexión real aún no está implementada. */
export function createWsClient() {
  return {
    status: WS_STATUS.DESCONECTADO,
    implemented: false,
    connect() { throw new Error('Cliente WSS pendiente (fase 7): requiere la API encendida y una sesión.'); },
    close() {}
  };
}
