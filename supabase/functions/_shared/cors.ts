/**
 * CORS compartido (EBIM-STD-DB-001 · D-19).
 *
 * Cerrado por defecto: sin lista de orígenes no se emite
 * `Access-Control-Allow-Origin` y el navegador bloquea la respuesta. Antes una
 * variable sin configurar abría la función a cualquier sitio (`*`), y eso es
 * exactamente lo que pasa en silencio cuando falta un secreto en un ambiente.
 *
 * `*` solo existe si el CÓDIGO lo pide con `PUBLIC_ORIGINS`, para contenido
 * público que no depende de quién pregunta (p. ej. `storefront-seo`). Nunca sale
 * de una variable de entorno: `parseAllowedOrigins` descarta el `*`. Un `*` con
 * `Authorization` es una invitación a que cualquier página use la sesión del
 * usuario.
 */

export const ALLOWED_HEADERS = [
  'authorization',
  'x-client-info',
  'apikey',
  'content-type',
  'x-correlation-id',
  'x-ebim-provisioning-key',
].join(', ')

/** Única forma de responder `*`: declararlo en el código de la función. */
export const PUBLIC_ORIGINS: readonly string[] = Object.freeze(['*'])

export type CorsOptions = {
  /** Orígenes permitidos. Vacío o ausente = ningún navegador. `PUBLIC_ORIGINS` = público. */
  allowedOrigins?: readonly string[]
  methods?: string[]
  /**
   * DOM-06 (2026-12-15): comprobación ADICIONAL para un origen que no está en la
   * lista fija. Las funciones de la vitrina la usan para aceptar el dominio
   * propio de una tienda (verificado y conectado), que la lista fija no puede
   * conocer. Un origen que no pasa ninguna de las dos sigue sin Allow-Origin.
   */
  isAllowedOrigin?: (origin: string) => Promise<boolean>
}

/**
 * Envuelve una comprobación de origen con una caché en memoria por instancia:
 * el preflight y la petición de un mismo visitante no consultan dos veces.
 * Un sí dura más que un no, para que un dominio recién conectado no espere
 * demasiado y uno recién desactivado deje de valer pronto.
 */
export function cachedOriginCheck(
  check: (origin: string) => Promise<boolean>,
  options: { okMs?: number; denyMs?: number; now?: () => number; max?: number } = {},
): (origin: string) => Promise<boolean> {
  const okMs = options.okMs ?? 5 * 60_000
  const denyMs = options.denyMs ?? 60_000
  const now = options.now ?? Date.now
  const max = options.max ?? 500
  const cache = new Map<string, { ok: boolean; until: number }>()
  return async (origin: string) => {
    const hit = cache.get(origin)
    if (hit && hit.until > now()) return hit.ok
    let ok = false
    try {
      ok = await check(origin)
    } catch {
      ok = false
    }
    if (cache.size >= max) cache.clear()
    cache.set(origin, { ok, until: now() + (ok ? okMs : denyMs) })
    return ok
  }
}

export function resolveAllowedOrigin(
  requestOrigin: string | null,
  allowedOrigins: readonly string[] | undefined,
): string | null {
  if (allowedOrigins === PUBLIC_ORIGINS) return '*'
  if (!requestOrigin || !allowedOrigins || allowedOrigins.length === 0) return null
  return allowedOrigins.includes(requestOrigin) ? requestOrigin : null
}

export function corsHeaders(
  requestOrigin: string | null,
  options: CorsOptions = {},
): Record<string, string> {
  const origin = resolveAllowedOrigin(requestOrigin, options.allowedOrigins)
  const methods = (options.methods ?? ['POST', 'OPTIONS']).join(', ')

  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': ALLOWED_HEADERS,
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }
  if (origin) headers['Access-Control-Allow-Origin'] = origin
  return headers
}

/** Lee la lista blanca de una variable de entorno separada por comas. */
export function parseAllowedOrigins(value: string | undefined | null): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item !== '*')
}
