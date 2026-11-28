// Cliente REST: URL base, Fetch con async/await, timeout y validación de JSON centralizados.
// Fases 1–5: solo diagnósticos públicos (GET / y GET /health/db).
// Fase 7: login, catálogo, ejecutar y DETENER (contratos en config.js → ROUTES), con el mismo request().
import { API_BASE, REQUEST_TIMEOUT_MS, ROUTES } from './config.js';

export class ApiError extends Error {
  /** kind: 'timeout' | 'network' | 'http' | 'json' */
  constructor(message, { kind, status = null, detail = null } = {}) {
    super(message); this.name = 'ApiError'; this.kind = kind; this.status = status; this.detail = detail;
  }
}

/**
 * Solicitud JSON con timeout. Abortar NO garantiza que el servidor cancele una orden ya recibida.
 * @param {string} path ruta relativa a API_BASE
 * @param {{method?:string, body?:object, token?:string, timeoutMs?:number, signal?:AbortSignal}} [opts]
 */
export async function request(path, { method = 'GET', body, token, timeoutMs = REQUEST_TIMEOUT_MS, signal } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('Tiempo agotado', 'TimeoutError')), timeoutMs);
  const onAbort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal, cache: 'no-store', credentials: 'omit'
    });
  } catch (error) {
    const timeout = controller.signal.reason?.name === 'TimeoutError';
    throw new ApiError(timeout ? `Sin respuesta en ${timeoutMs} ms` : 'Sin conexión con la API (red, CORS o instancia apagada)', { kind: timeout ? 'timeout' : 'network' });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
  const text = await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch {
      throw new ApiError(`Respuesta no JSON (HTTP ${response.status})`, { kind: 'json', status: response.status });
    }
  }
  if (!response.ok) {
    const detail = typeof data?.detail === 'string' ? data.detail : JSON.stringify(data?.detail ?? data);
    throw new ApiError(`HTTP ${response.status}: ${detail}`, { kind: 'http', status: response.status, detail });
  }
  return { status: response.status, data };
}

/** Diagnóstico de la API (GET /). */
export async function checkApi() {
  const { status, data } = await request(ROUTES.apiHealth, { timeoutMs: 5000 });
  if (typeof data?.mensaje !== 'string') throw new ApiError('Respuesta de salud inesperada', { kind: 'json', status });
  return { status, mensaje: data.mensaje, entorno: data.entorno ?? null };
}

/** Diagnóstico real de RDS (GET /health/db). 503 = la API responde pero RDS no. */
export async function checkRds() {
  const { status, data } = await request(ROUTES.dbHealth, { timeoutMs: 6000 });
  if (data?.conexion !== 'exitosa') throw new ApiError('RDS no confirmó la conexión', { kind: 'json', status });
  return { status, version: data.version_mysql ?? null };
}
