// Filtro temporal, arbitraje y máquina de estados de seguridad. SIN DOM y SIN red:
// el envío real o simulado se inyecta como "sender" (adaptador), así se puede reutilizar en CONTROL.
//
// Estados: DESARMADO · LOCAL (envío simulado) · ARMADO (envío real) · ENVIANDO (solicitud en vuelo) · ERROR.
// Reglas:
//  - Un gesto debe ser estable `stableMs` para aceptarse; se envía UNA vez por transición, nunca por fotograma.
//  - Ambos puños o el botón DETENER: DETENER inmediato y prioritario.
//  - Pérdida de mano, ambigüedad o conflicto sostenidos `lossMs`: DETENER si había algo activo.
//  - Un solo movimiento activo; cambio de dirección = DETENER y luego el nuevo movimiento.
//  - Tras DETENER no se reanuda: hace falta ver ambas manos en neutral (desenclavar).
//  - Error de envío: ERROR + intento de DETENER; exige rearme manual. Respuestas tardías se ignoran.
//  - Una respuesta HTTP aceptada NO es ejecución física: el controlador nunca la reporta como tal.

export const STATES = Object.freeze({
  DESARMADO: 'DESARMADO', LOCAL: 'LOCAL', ARMADO: 'ARMADO', ENVIANDO: 'ENVIANDO', ERROR: 'ERROR'
});

/**
 * Combina el resultado de ambas manos en un candidato de cuadro. Pura.
 * @param {{Left?:object|null, Right?:object|null}} hands resultados de classifyHand por mano
 * @param {object} gestureMap GESTURE_MAP
 * @param {object} symbols SYMBOLS
 * @returns {{kind:string, symbol?:string, hand?:string, reason:string, key:string}}
 */
export function combineHands(hands, gestureMap, symbols) {
  const L = hands?.Left ?? null;
  const R = hands?.Right ?? null;
  const make = (kind, extra = {}) => ({ kind, reason: '', ...extra, key: `${kind}:${extra.symbol ?? ''}` });

  if (L?.gesture === 'FIST' && R?.gesture === 'FIST') return make('STOP', { reason: 'ambos puños' });
  if (!L || !R) {
    const faltan = [!L && 'izquierda', !R && 'derecha'].filter(Boolean).join(' y ');
    return make('LOSS', { reason: `sin seguimiento de mano ${faltan}` });
  }

  const resolve = (res, hand) => {
    if (res.gesture === 'NEUTRAL') return { neutral: true };
    const symbol = gestureMap[hand]?.[res.gesture];
    if (!symbol) return { invalid: `${hand === 'Left' ? 'izquierda' : 'derecha'}: ${res.gesture} sin asignar` };
    return { symbol };
  };
  const l = resolve(L, 'Left');
  const r = resolve(R, 'Right');
  if (l.invalid || r.invalid) return make('AMBIGUOUS', { reason: l.invalid || r.invalid });
  if (l.symbol && r.symbol) return make('CONFLICT', { reason: `conflicto ${l.symbol} / ${r.symbol}` });
  const chosen = l.symbol ? { symbol: l.symbol, hand: 'Left' } : r.symbol ? { symbol: r.symbol, hand: 'Right' } : null;
  if (!chosen) return make('NEUTRAL', { reason: 'ambas manos en neutral' });
  const tipo = symbols[chosen.symbol]?.tipo;
  return make(tipo === 'toggle' ? 'TOGGLE' : 'MOVE', { ...chosen, reason: symbols[chosen.symbol]?.etiqueta ?? chosen.symbol });
}

/** Adaptador de envío simulado (modo local): no usa red. */
export function createLocalSender(latencyMs = 100) {
  const wait = () => new Promise((r) => setTimeout(r, latencyMs));
  return {
    kind: 'local',
    async send(symbol, def) { await wait(); return { simulated: true, status: 'SIM', estado: 'simulado', codigo: def?.codigo }; },
    async stop() { await wait(); return { simulated: true, status: 'SIM', estado: 'simulado', codigo: 0 }; }
  };
}

/**
 * @param {{config:object, symbols:object, sender?:object, now?:()=>number}} opts
 */
export function createCommandController({ config, symbols, sender = null, now = () => performance.now() }) {
  const listeners = new Set();
  let mode = STATES.DESARMADO;     // DESARMADO | LOCAL | ARMADO | ERROR
  let activeSender = sender;
  let activeSymbol = null;         // movimiento sostenido aceptado por el canal
  let inFlight = null;             // { symbol, gen }
  let stopPromise = null;
  let generation = 0;
  let latched = true;              // exige neutral antes del primer comando
  let cand = { key: null, since: 0, handled: false, data: null };
  let lastStableKey = null;

  const emit = (type, data = {}) => {
    const evt = { type, at: now(), ...data };
    for (const fn of listeners) { try { fn(evt); } catch (e) { /* un listener no debe romper el control */ } }
  };
  const state = () => {
    if (mode === STATES.ARMADO && (inFlight || stopPromise)) return STATES.ENVIANDO;
    return mode;
  };
  const emitState = (reason = '') => emit('state', { state: state(), mode, activeSymbol, latched, reason });
  const canSend = () => mode === STATES.LOCAL || mode === STATES.ARMADO;

  function stopInternal(reason, { latch = true } = {}) {
    generation += 1; // invalida respuestas de solicitudes anteriores
    const hadActive = activeSymbol !== null || inFlight !== null;
    activeSymbol = null;
    if (latch) latched = true;
    if (!canSend() || !activeSender) {
      emit('stop', { reason, sent: false, detail: 'sin canal de envío habilitado' });
      emitState(reason);
      return Promise.resolve({ sent: false });
    }
    if (stopPromise) return stopPromise; // DETENER ya en curso: no se duplica
    const gen = generation;
    emit('stop', { reason, sent: true, hadActive });
    emitState(reason);
    stopPromise = (async () => {
      try {
        const res = await activeSender.stop(reason);
        emit('stop-response', { reason, ok: true, response: res, gen });
        return { sent: true, ok: true, response: res };
      } catch (error) {
        emit('error', { reason: `DETENER falló: ${error?.message ?? error}`, error });
        if (mode === STATES.ARMADO) mode = STATES.ERROR;
        return { sent: true, ok: false, error };
      } finally {
        stopPromise = null;
        emitState();
      }
    })();
    return stopPromise;
  }

  async function dispatch(symbol) {
    const def = symbols[symbol];
    const gen = generation;
    inFlight = { symbol, gen };
    emit('request', { symbol, codigo: def?.codigo, tipo: def?.tipo });
    emitState();
    try {
      const res = await activeSender.send(symbol, def);
      if (gen !== generation) { emit('ignored', { symbol, reason: 'respuesta tardía tras DETENER', response: res }); return; }
      if (def?.tipo === 'sostenido') activeSymbol = symbol;
      emit('response', { symbol, ok: true, response: res });
    } catch (error) {
      if (gen !== generation) { emit('ignored', { symbol, reason: 'error tardío tras DETENER', error }); return; }
      emit('response', { symbol, ok: false, error });
      fail(`envío de ${symbol} falló: ${error?.message ?? error}`);
    } finally {
      if (inFlight?.gen === gen && inFlight.symbol === symbol) inFlight = null;
      emitState();
    }
  }

  function fail(reason) {
    const p = stopInternal(reason); // intenta DETENER si el canal sigue disponible
    mode = STATES.ERROR;
    emit('error', { reason });
    emitState(reason);
    return p;
  }

  function update(candidate, t = now()) {
    if (!candidate) return;
    if (candidate.key !== cand.key) cand = { key: candidate.key, since: t, handled: false, data: candidate };
    else cand.data = candidate;
    const elapsed = t - cand.since;

    // DETENER por ambos puños: inmediato, una vez por episodio.
    if (candidate.kind === 'STOP') {
      if (!cand.handled) { cand.handled = true; stopInternal(candidate.reason); }
      return;
    }

    const stable = (['LOSS', 'AMBIGUOUS', 'CONFLICT'].includes(candidate.kind) ? elapsed >= config.lossMs : elapsed >= config.stableMs);
    if (stable && lastStableKey !== candidate.key) {
      lastStableKey = candidate.key;
      emit('stable', { candidate });
    }
    if (!stable) return;

    switch (candidate.kind) {
      case 'LOSS': case 'AMBIGUOUS': case 'CONFLICT':
        if (!cand.handled) {
          cand.handled = true;
          if (activeSymbol || inFlight) stopInternal(candidate.reason);
          else latched = true;
        }
        return;
      case 'NEUTRAL':
        if (latched) { latched = false; emitState('neutral: listo para comandos'); }
        if (!cand.handled && (activeSymbol || inFlight)) { cand.handled = true; stopInternal('mano en neutral', { latch: false }); }
        return;
      case 'MOVE':
      case 'TOGGLE': {
        if (cand.handled || latched || !canSend() || !activeSender || inFlight || stopPromise) return;
        if (candidate.kind === 'TOGGLE' && activeSymbol) { cand.handled = true; emit('ignored', { symbol: candidate.symbol, reason: 'toggle bloqueado: hay un movimiento activo' }); return; }
        if (candidate.symbol === activeSymbol) { cand.handled = true; return; } // duplicado
        if (activeSymbol && config.stopBetweenDirections) { stopInternal(`cambio de dirección a ${candidate.symbol}`, { latch: false }); return; }
        cand.handled = true;
        dispatch(candidate.symbol);
        return;
      }
      default:
    }
  }

  return {
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** Inicia en LOCAL o ARMADO. Desde ERROR equivale al rearme manual. */
    start(newMode, newSender = activeSender) {
      if (newMode !== STATES.LOCAL && newMode !== STATES.ARMADO) throw new Error(`modo inválido: ${newMode}`);
      generation += 1;
      activeSender = newSender;
      mode = newMode; activeSymbol = null; inFlight = null; latched = true;
      cand = { key: null, since: 0, handled: false, data: null }; lastStableKey = null;
      emitState(`iniciado en ${newMode}`);
    },
    /** DETENER prioritario (botón o sistema). No desarma. */
    stop(reason = 'DETENER') { return stopInternal(reason); },
    /** DETENER y pasar a DESARMADO. */
    disarm(reason = 'desarmado') {
      const p = stopInternal(reason);
      mode = STATES.DESARMADO;
      emitState(reason);
      return p;
    },
    fail,
    update,
    getState() {
      return {
        state: state(), mode, activeSymbol, latched, inFlight: inFlight?.symbol ?? null,
        candidate: cand.data, candidateSince: cand.since, stopping: stopPromise !== null
      };
    }
  };
}
