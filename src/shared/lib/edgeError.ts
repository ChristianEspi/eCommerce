/**
 * Lectura del error de una Edge Function invocada con `functions.invoke`.
 *
 * El SDK envuelve el fallo en un `FunctionsHttpError` y deja la respuesta
 * cruda en `error.context`. El código de negocio (`{error:{code}}`) es lo único
 * que la UI puede traducir: el mensaje del servidor está en un solo idioma y
 * puede cambiar sin aviso.
 */
export const INTERNAL_ERROR_CODE = 'ERROR_INTERNO'
/** La petición no llegó (sin red, o el navegador la bloqueó por CORS). */
export const NETWORK_ERROR_CODE = 'SIN_CONEXION'
/** Respondió 401 sin cuerpo de negocio: la sesión no vale. */
export const SESSION_ERROR_CODE = 'NO_AUTENTICADO'

/**
 * 2026-12-15: antes TODO lo que no traía `{error:{code}}` acababa en
 * `ERROR_INTERNO`, y la pantalla decía «No se pudo completar» tanto si no había
 * red como si el servidor falló o la sesión venció. Ahora se separan, para que
 * el mensaje diga qué hacer.
 */
export async function codeFromInvokeError(error: unknown): Promise<string> {
  const name = (error as { name?: unknown } | null)?.name
  if (name === 'FunctionsFetchError') return NETWORK_ERROR_CODE
  const context = (error as { context?: unknown } | null)?.context
  if (context instanceof Response) {
    try {
      const payload: unknown = await context.clone().json()
      const code = (payload as { error?: { code?: unknown } })?.error?.code
      if (typeof code === 'string') return code
    } catch {
      /* la función no respondió JSON: se decide por el estado HTTP */
    }
    if (context.status === 401) return SESSION_ERROR_CODE
  }
  return INTERNAL_ERROR_CODE
}

/**
 * Fallo de una etapa del checkout (P07-SaaS).
 *
 * `code` es lo mismo de siempre. Lo nuevo es `stage` —en qué paso del pipeline
 * murió— y `retryable` —si insistir tiene sentido—, y las dos las decide el
 * SERVIDOR: deducirlas en el navegador a partir del código sería una segunda
 * tabla de clasificación que se desincronizaría de la primera.
 *
 * El `message` del servidor no se lee ni se devuelve, igual que arriba: viene
 * en un solo idioma y el texto que ve el comprador sale de i18n.
 */
export interface EdgeFailure {
  code: string
  stage: string | null
  retryable: boolean
}

export async function failureFromInvokeError(error: unknown): Promise<EdgeFailure> {
  // Sin red o bloqueada por CORS: insistir sí puede servir (2026-12-15).
  if ((error as { name?: unknown } | null)?.name === 'FunctionsFetchError') {
    return { code: NETWORK_ERROR_CODE, stage: null, retryable: true }
  }
  const context = (error as { context?: unknown } | null)?.context
  if (context instanceof Response) {
    try {
      const payload: unknown = await context.clone().json()
      const body = (payload as { error?: { code?: unknown; stage?: unknown; retryable?: unknown } })
        ?.error
      if (body && typeof body.code === 'string') {
        return {
          code: body.code,
          stage: typeof body.stage === 'string' ? body.stage : null,
          retryable: body.retryable === true,
        }
      }
    } catch {
      /* la función no respondió JSON: se cae al genérico */
    }
  }
  return { code: INTERNAL_ERROR_CODE, stage: null, retryable: false }
}
