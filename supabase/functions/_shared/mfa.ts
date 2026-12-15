/**
 * MFA en el borde (fase 2 del estándar EBIM de MFA, 2026-12-15).
 *
 * La regla vive en la base (`ebim.mfa_satisfied`, migración 20261215100000) y la
 * consulta `public.my_mfa_status()` con el token del usuario. Este módulo solo
 * traduce esa respuesta a un error HTTP con un código que el front entiende:
 *
 *   · MFA_REQUERIDO       → tiene factor: llevarle al reto del código.
 *   · MFA_ALTA_REQUERIDA  → su rol lo exige y aún no tiene factor: llevarle a
 *                           vincular la app autenticadora.
 *
 * Es puro a propósito (sin red ni SDK): se prueba con Vitest y el `tsc` del repo.
 * Una respuesta con forma inesperada NIEGA: si la base no dice que se cumple,
 * no se cumple.
 */
import { AppError } from './errors.ts'

export interface MfaStatus {
  readonly aal: string
  readonly has_factor: boolean
  readonly required: boolean
  readonly satisfied: boolean
}

export function parseMfaStatus(raw: unknown): MfaStatus | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.aal !== 'string' || typeof r.has_factor !== 'boolean'
      || typeof r.required !== 'boolean' || typeof r.satisfied !== 'boolean') {
    return null
  }
  return { aal: r.aal, has_factor: r.has_factor, required: r.required, satisfied: r.satisfied }
}

/** null = puede seguir. Un error = lo que hay que responder. */
export function mfaGate(raw: unknown): AppError | null {
  const status = parseMfaStatus(raw)
  if (!status) {
    return new AppError('MFA_REQUERIDO', 'No se pudo comprobar la verificación en dos pasos', 403)
  }
  if (status.satisfied) return null
  return status.has_factor
    ? new AppError('MFA_REQUERIDO', 'Ingresa el código de tu app autenticadora para continuar', 403)
    : new AppError('MFA_ALTA_REQUERIDA', 'Tu rol exige verificación en dos pasos: vincula una app autenticadora', 403)
}
