/**
 * Verificación de firma del token del hub.
 *
 * Vive en `_runtime` porque necesita el SDK y una llamada de red: `_shared` es
 * TypeScript puro que compila el `tsc` del repo.
 *
 * Por qué existe: `decodeClaims` NO verifica nada — solo lee el payload. Eso es
 * suficiente cuando la consulta viaja después con el mismo token y la RLS
 * vuelve a decidir, pero NO cuando el siguiente paso usa `service_role` y salta
 * la RLS, que es exactamente el caso del alta de tenant. Ahí un token inventado
 * a mano crearía un espacio a nombre de cualquiera.
 *
 * Desde 2026-12-10 TODA función que lee el tenant del token pasa por aquí, no
 * solo las que usan `service_role` (EBIM-STD-DB-001 · D-20): el flag
 * `verify_jwt` del gateway no puede ser la única defensa, y un contexto leído
 * de un token sin verificar también decide a quién se le cobra la cuota de IA.
 */
import {
  bearerToken,
  decodeClaims,
  tenantContext,
  type HubClaims,
  type TenantContext,
} from '../_shared/auth.ts'
import { fromDatabaseError, unauthorized } from '../_shared/errors.ts'
import { mfaGate } from '../_shared/mfa.ts'
import { userClient } from './clients.ts'

/**
 * Valida el token contra el servidor de auth del proyecto (que en Modo A lo
 * valida a su vez contra el JWKS del hub) y solo entonces lee sus claims.
 *
 * El `sub` verificado tiene que coincidir con el del payload: si no, el token
 * que se envió a validar no es el mismo del que se están leyendo los claims.
 *
 * Tokens revocados (MFA, 2026-12-15): el servidor de Auth comprueba que la
 * sesión del `session_id` siga abierta y, si se cerró (recuperación, cambio de
 * factor, «cerrar sesiones»), `getUser` falla con `session_not_found` → 401.
 */
export async function verifyHubToken(request: Request): Promise<HubClaims> {
  const token = bearerToken(request)

  const { data, error } = await userClient(request).auth.getUser(token)
  if (error || !data?.user) {
    throw unauthorized('El token no es valido para este proyecto')
  }

  const claims = decodeClaims(token)
  if (claims.sub !== data.user.id) {
    throw unauthorized('El token no corresponde al usuario verificado')
  }
  return claims
}

/**
 * Segundo factor (estándar EBIM de MFA, 2026-12-15). La base decide con
 * `my_mfa_status()`, consultada con el token del usuario; aquí solo se traduce
 * a un 403 con código (`MFA_REQUERIDO` / `MFA_ALTA_REQUERIDA`) para que el front
 * lleve a la persona al reto o al alta, en vez de un «sin permiso» genérico.
 *
 * Las funciones que leen con el token del usuario ya quedaban protegidas por la
 * RLS; las que siguen con `service_role` dependen de esta comprobación.
 */
export async function requireMfa(request: Request): Promise<void> {
  const { data, error } = await userClient(request).rpc('my_mfa_status')
  if (error) throw fromDatabaseError(error)
  const blocked = mfaGate(data)
  if (blocked) throw blocked
}

/**
 * Camino habitual del backoffice: token verificado → claims → contexto de
 * tenant. La organización y la sociedad salen solo de aquí (contrato §2.2).
 *
 * Exige MFA por defecto. `{ mfa: false }` solo donde la función no entrega ni
 * cambia datos del tenant por sí misma; cada excepción está listada y
 * justificada en `supabase/tests/edge-auth-verify.test.ts`.
 */
export async function requireVerifiedTenantContext(
  request: Request,
  options: { mfa?: boolean } = {},
): Promise<{
  token: string
  context: TenantContext
}> {
  const claims = await verifyHubToken(request)
  if (options.mfa !== false) await requireMfa(request)
  return { token: bearerToken(request), context: tenantContext(claims) }
}
