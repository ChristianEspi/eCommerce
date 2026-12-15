/**
 * Re-verificación diaria del dominio propio (DOM-09, 2026-12-15): qué hacer con
 * el resultado de comprobar los registros de conexión de un dominio conectado.
 *
 *  · todos los registros publicados como se pidió → `ok`;
 *  · alguno falta o apunta a otro sitio            → `lost` (la base avisa, y
 *    tras 7 días seguidos desactiva el dominio);
 *  · algún resolvedor no respondió                 → `unknown`: no se toca nada.
 *    No se castiga a un comercio porque el DNS público tuvo un mal momento.
 *
 * Puro a propósito: se prueba sin red.
 */
import type { ConnectionCheck } from './dnsVerify.ts'

export type RecheckDecision = 'ok' | 'lost' | 'unknown'

export function decideRecheck(checks: readonly ConnectionCheck[]): RecheckDecision {
  if (checks.length === 0) return 'unknown'
  if (checks.some((c) => c.status === 'missing' || c.status === 'different')) return 'lost'
  if (checks.some((c) => c.status === 'unknown')) return 'unknown'
  return 'ok'
}
