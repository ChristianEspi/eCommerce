import type { MessageKey } from '@/shared/i18n/messages'

/**
 * Mensajes para los fallos que NO son de una pantalla en particular (2026-12-15).
 *
 * Cada pantalla traduce sus códigos de negocio; lo que queda —sin conexión,
 * sesión vencida, segundo factor, servidor caído, tenant suspendido o un
 * código que la pantalla no conoce— salía como «No se pudo completar. Inténtalo
 * de nuevo.», que no dice qué pasó ni qué hacer. Esto da el texto común y, si el
 * código es desconocido, lo muestra para que se pueda pasar a soporte.
 */
const COMMON: Record<string, MessageKey> = {
  SIN_CONEXION: 'errors.network',
  NO_AUTENTICADO: 'errors.session',
  SESION_REVOCADA: 'errors.session',
  MFA_REQUERIDO: 'errors.mfa',
  MFA_ALTA_REQUERIDA: 'errors.mfa',
  ERROR_INTERNO: 'errors.server',
  TENANT_SUSPENDED: 'errors.suspended',
  RATE_LIMITED: 'errors.rateLimited',
  LIMITE_DE_TASA: 'errors.rateLimited',
}

/** La clave común de un código transversal, o null si es un código de negocio de la pantalla. */
export function commonErrorKey(code: string | null | undefined): MessageKey | null {
  return (code && COMMON[code]) || null
}

type Translate = (key: MessageKey) => string

/** Texto para un código que la pantalla no tradujo por su cuenta. */
export function commonErrorText(code: string | null | undefined, t: Translate): string {
  const key = code ? COMMON[code] : undefined
  if (key) return t(key)
  return t('errors.unknownWithCode').replace('{code}', code || 'DESCONOCIDO')
}
