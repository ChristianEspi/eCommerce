import { AppError, type AppErrorKind } from '@/domain/errors'
import type { BoundaryId } from '@/domain/boundaries'
import type { MessageKey } from '@/shared/i18n/messages'
import { commonErrorKey } from './commonErrors'

/**
 * Lectura del CÓDIGO de un error que viene de la base, y error de UI.
 *
 * Las funciones de negocio de este proyecto levantan `CODIGO: mensaje` (P02) y
 * PostgREST devuelve el `SQLSTATE`. La UI traduce el código, nunca el mensaje:
 * el de Postgres filtra internos del esquema y el de la Edge Function viene en
 * un solo idioma.
 *
 * Este módulo es, junto a `edgeError.ts`, el ÚNICO sitio del repositorio donde
 * se interpreta texto de error. A partir de aquí todo circula como código y
 * como `kind` (`@/domain/errors`), y la prueba de arquitectura verifica que
 * ninguna feature vuelve a construir un `Error` con el mensaje crudo del
 * servidor.
 *
 * Vive en `shared` porque lo usan por igual el catálogo y los pedidos, y dos
 * copias de la misma expresión regular se separan solas (precedente P05 #45).
 */
export type PostgrestLike = { message?: string; code?: string } | null | undefined

export const INTERNAL_DB_CODE = 'ERROR_INTERNO'

/**
 * ¿El error de Postgres nombra esta restricción o tabla? Para distinguir dos
 * errores con el MISMO código (p. ej. dos `23505` o dos `23514`) sin que el
 * texto del servidor salga de este módulo: se devuelve un sí/no, no el texto.
 */
export function dbErrorMentions(error: PostgrestLike, pattern: RegExp): boolean {
  return pattern.test(error?.message ?? '')
}

/**
 * lifecycle.v1: lo que levanta el guardián de la base cuando EBIM MasterAdmin
 * suspendió la cuenta (SQLSTATE `PT423`). Es transversal: cualquier escritura
 * de cualquier pantalla puede recibirlo.
 */
export const TENANT_SUSPENDED_CODE = 'TENANT_SUSPENDED'
const TENANT_SUSPENDED_SQLSTATE = 'PT423'

/** La petición no llegó a la base (sin red o bloqueada por el navegador). */
export const NETWORK_CODE = 'SIN_CONEXION'
/** PostgREST rechazó el token: vencido o inválido. */
export const SESSION_CODE = 'NO_AUTENTICADO'
const NETWORK_MESSAGE = /failed to fetch|networkerror|load failed|fetch failed|network request failed/i
const SESSION_SQLSTATES = new Set(['PGRST301', 'PGRST302', 'PGRST303'])

export function codeFromDbError(error: PostgrestLike): string {
  const raw = (error?.message ?? '').trim()
  const business = /(?:^|[:\s])([A-Z][A-Z0-9_]{3,60}):\s/.exec(raw)?.[1]
  if (business) return business
  if (error?.code === TENANT_SUSPENDED_SQLSTATE) return TENANT_SUSPENDED_CODE
  // 2026-12-15: sin red, `supabase-js` devuelve «Failed to fetch» con el código
  // VACÍO, y la pantalla lo pintaba como un fallo genérico. Y un token vencido
  // llega como PGRST301/303, que ninguna pantalla traducía.
  if (NETWORK_MESSAGE.test(raw)) return NETWORK_CODE
  if (error?.code && SESSION_SQLSTATES.has(error.code)) return SESSION_CODE
  return error?.code || INTERNAL_DB_CODE
}

/**
 * Error de aplicación con su clave de i18n ya resuelta.
 *
 * Antes de P01 había cinco clases con exactamente estos dos campos
 * (`CatalogError`, `OrderError`, `CheckoutError`, `SettingsError`,
 * `BootstrapError`) y ningún antepasado común, así que nada transversal podía
 * preguntarle a un error qué clase de fallo era sin conocer las cinco listas de
 * códigos. Siguen existiendo las cinco —cada dominio traduce lo suyo, y «no
 * encontrado» no se le cuenta igual a un comprador que a un administrador— pero
 * ahora heredan de `AppError` y traen `kind` y `boundary` sin que su firma
 * cambie.
 */
export class UiError extends AppError {
  readonly key: MessageKey

  constructor(input: {
    boundary: BoundaryId
    key: MessageKey
    code: string
    kind?: AppErrorKind
    cause?: unknown
  }) {
    super({
      boundary: input.boundary,
      code: input.code,
      ...(input.kind ? { kind: input.kind } : {}),
      ...(input.cause !== undefined ? { cause: input.cause } : {}),
    })
    this.name = 'UiError'
    // Cuenta suspendida (lifecycle.v1): el mismo aviso claro en TODAS las
    // pantallas, sin que cada feature tenga que conocer el código. Una feature
    // que ya eligió un texto propio de lifecycle (la vitrina) lo conserva.
    //
    // 2026-12-15 · Lo mismo para los fallos que no son de ninguna pantalla: sin
    // conexión, sesión vencida, segundo factor, servidor, límite de tasa. Antes
    // cada feature los mandaba a su «No se pudo… Inténtalo de nuevo», que no dice
    // qué pasó ni qué hacer. Los códigos de negocio de cada pantalla no cambian.
    const common = commonErrorKey(input.code)
    this.key =
      input.code === TENANT_SUSPENDED_CODE && !input.key.startsWith('tenantLifecycle.')
        ? 'tenantLifecycle.error'
        : common && input.code !== TENANT_SUSPENDED_CODE
          ? common
          : input.key
  }
}

/** `true` si el error trae una clave de i18n que la pantalla puede pintar. */
export function isUiError(value: unknown): value is UiError {
  return value instanceof UiError
}
