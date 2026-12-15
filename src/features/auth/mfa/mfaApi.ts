import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import type { MessageKey } from '@/shared/i18n/messages'
import { getSupabaseClient } from '@/shared/lib/supabase'
import { useSessionContext } from '../session-context'
import { sessionClaims } from '../session'

/**
 * Verificación en dos pasos (TOTP), fase 3 del estándar EBIM de MFA (2026-12-15).
 *
 * La regla la decide la BASE (`public.my_mfa_status`, migración 20261215100000):
 * aquí solo se pregunta y se muestra. Que el front se equivoque no abre nada —la
 * RLS y las Edge Functions exigen AAL2 por su cuenta—; como mucho enseñaría una
 * pantalla que no toca.
 *
 * El factor (alta, reto, baja) es de Supabase Auth: `auth.mfa.*`. Ni el secreto
 * ni el QR ni los códigos se guardan ni se registran en ninguna parte.
 */

export const mfaStatusSchema = z.object({
  aal: z.string(),
  has_factor: z.boolean(),
  role: z.string().nullable(),
  role_required: z.boolean(),
  /** Plazo de gracia de su rol (MFA-04): hasta esta fecha entra sin el código. */
  grace_until: z.string().nullable().optional(),
  required: z.boolean(),
  satisfied: z.boolean(),
})
export type MfaStatus = z.infer<typeof mfaStatusSchema>

export const MFA_STATUS_KEY = ['mfa-status'] as const

/**
 * Estado MFA del usuario en su sociedad activa.
 *
 * La clave lleva el `session_id` del token (cambia en cada inicio de sesión) y
 * el `aal` (cambia al pasar el reto): un inicio de sesión nuevo NUNCA reutiliza
 * la respuesta de otro. Sin esto, salir y volver a entrar en AAL1 devolvía el
 * «cumple» de antes de activar la app y la puerta no pedía el código hasta
 * recargar (2026-12-15). `staleTime: 0`: la puerta siempre pregunta a la base.
 */
export function useMfaStatus() {
  const { session, status } = useSessionContext()
  const claims = sessionClaims(session)
  const aal = String(claims.aal ?? 'aal1')
  const sessionId = typeof claims.session_id === 'string' ? claims.session_id : null
  return useQuery<MfaStatus>({
    queryKey: [...MFA_STATUS_KEY, session?.user?.id ?? null, sessionId, aal],
    enabled: status === 'authenticated' && Boolean(session),
    staleTime: 0,
    queryFn: async () => {
      const { data, error } = await getSupabaseClient().rpc('my_mfa_status')
      if (error) throw error
      return mfaStatusSchema.parse(data)
    },
  })
}

export function useInvalidateMfaStatus() {
  const queryClient = useQueryClient()
  return () => void queryClient.invalidateQueries({ queryKey: MFA_STATUS_KEY })
}

// ---------------------------------------------------------------------------
// Factores (Supabase Auth)
// ---------------------------------------------------------------------------

export interface TotpFactor {
  id: string
  status: 'verified' | 'unverified'
  friendlyName: string | null
  createdAt?: string | null
}

export interface EnrollmentStart {
  factorId: string
  /** SVG como data URI, listo para un <img>. */
  qrCode: string
  /** Clave para escribir a mano si la cámara no lee el QR. */
  secret: string
}

/** Todos los factores TOTP verificados del usuario (MFA-05: puede tener varios dispositivos). */
export async function listVerifiedTotp(): Promise<TotpFactor[]> {
  const { data, error } = await getSupabaseClient().auth.mfa.listFactors()
  if (error) throw error
  return (data?.totp ?? [])
    .filter((f) => f.status === 'verified')
    .map((f) => ({
      id: f.id,
      status: 'verified' as const,
      friendlyName: f.friendly_name ?? null,
      createdAt: (f as { created_at?: string }).created_at ?? null,
    }))
}

/** El primer factor TOTP verificado del usuario, si tiene uno. */
export async function getVerifiedTotp(): Promise<TotpFactor | null> {
  return (await listVerifiedTotp())[0] ?? null
}

/**
 * Bitácora y aviso por correo de un cambio del propio factor (MFA-11). La base
 * comprueba el alta contra los factores reales. Si falla, el cambio ya está
 * hecho en Supabase Auth: no se le corta el flujo a la persona por un aviso.
 */
export async function recordMfaEvent(event: 'factor_added' | 'factor_removed'): Promise<void> {
  try {
    await getSupabaseClient().rpc('mfa_record_event', { p_event: event })
  } catch {
    // El aviso es un extra; el factor ya cambió.
  }
}

/**
 * Empieza el alta: Supabase crea un factor SIN verificar y devuelve el QR.
 *
 * Antes borra los altas a medias que hubieran quedado (cerrar la pestaña con el
 * QR en pantalla): Supabase no deja crear otro con el mismo nombre.
 */
export async function startTotpEnrollment(friendlyName: string): Promise<EnrollmentStart> {
  const client = getSupabaseClient()
  const { data: list, error: listError } = await client.auth.mfa.listFactors()
  if (listError) throw listError
  for (const stale of (list?.all ?? []).filter((f) => f.status === 'unverified')) {
    await client.auth.mfa.unenroll({ factorId: stale.id })
  }
  const { data, error } = await client.auth.mfa.enroll({ factorType: 'totp', friendlyName })
  if (error || !data || data.type !== 'totp') throw error ?? new Error('MFA_ALTA_FALLIDA')
  return { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret }
}

/**
 * Comprueba un código contra el factor. Con éxito, Supabase emite una sesión
 * AAL2 nueva (y un `amr` con la hora del reto, que es lo que mira la base para
 * «verificación reciente»).
 */
export async function verifyTotpCode(factorId: string, code: string): Promise<void> {
  const { error } = await getSupabaseClient().auth.mfa.challengeAndVerify({ factorId, code })
  if (error) throw error
}

export async function removeTotpFactor(factorId: string): Promise<void> {
  const { error } = await getSupabaseClient().auth.mfa.unenroll({ factorId })
  if (error) throw error
}

/** Solo 6 dígitos: lo que generan las apps autenticadoras. */
export const TOTP_CODE = /^\d{6}$/

/** Errores de Supabase Auth y de la base, traducidos a un texto para la persona. */
export function mfaErrorKey(error: unknown): MessageKey {
  const raw = error as { code?: string; message?: string } | null
  const code = raw?.code ?? ''
  const message = raw?.message ?? ''
  if (code === 'mfa_verification_failed' || /invalid totp/i.test(message)) return 'mfa.error.invalidCode'
  if (code === 'mfa_challenge_expired' || /expired/i.test(message)) return 'mfa.error.expired'
  if (/MFA_VERIFICACION_RECIENTE/.test(message)) return 'mfa.error.recent'
  if (/MFA_ACTIVA_TU_FACTOR/.test(message)) return 'mfa.error.activateOwn'
  if (/MFA_RESET_OWNER/.test(message)) return 'mfa.error.resetOwner'
  if (/MFA_RESET_OTRA_ORGANIZACION/.test(message)) return 'mfa.error.resetOtherOrg'
  if (/MFA_RESET_OPERADOR/.test(message)) return 'mfa.error.resetOperator'
  if (/MFA_GRACIA_INVALIDA/.test(message)) return 'mfa.error.grace'
  if (/MFA_NO_AUTORIZADO/.test(message)) return 'mfa.error.notAllowed'
  if (/SESION_REVOCADA/.test(message)) return 'mfa.error.sessionRevoked'
  if (/MOTIVO_REQUERIDO/.test(message)) return 'mfa.error.reason'
  return 'mfa.error.generic'
}

// ---------------------------------------------------------------------------
// Política de la sociedad y recuperación de miembros
// ---------------------------------------------------------------------------

export const MFA_POLICY_ROLES = ['owner', 'admin', 'catalog', 'orders', 'sales_rep', 'viewer'] as const
export type MfaPolicyRole = (typeof MFA_POLICY_ROLES)[number]

const policySchema = z.object({
  required_roles: z.array(z.enum(MFA_POLICY_ROLES)),
  pending: z.record(z.string()).default({}),
  grace_days: z.number().int().default(0),
})

export interface MfaPolicy {
  /** Roles que ya deben usar el código. */
  required: MfaPolicyRole[]
  /** Roles con plazo de gracia: rol → desde cuándo se exige (MFA-04). */
  pending: Partial<Record<MfaPolicyRole, string>>
  graceDays: number
}

/** Política de la sociedad activa. Sin fila = nadie obligado. */
export function useMfaPolicy(companyId: string | null) {
  return useQuery<MfaPolicy>({
    queryKey: ['mfa-policy', companyId],
    enabled: Boolean(companyId),
    queryFn: async () => {
      const { data, error } = await getSupabaseClient()
        .from('mfa_settings')
        .select('required_roles, pending, grace_days')
        .eq('company_id', companyId as string)
        .maybeSingle()
      if (error) throw error
      if (!data) return { required: [], pending: {}, graceDays: 0 }
      const parsed = policySchema.parse(data)
      const now = Date.now()
      // Un plazo vencido ya es obligación: se muestra como tal.
      const pending: Partial<Record<MfaPolicyRole, string>> = {}
      const required = new Set<MfaPolicyRole>(parsed.required_roles)
      for (const [role, until] of Object.entries(parsed.pending)) {
        if (!(MFA_POLICY_ROLES as readonly string[]).includes(role)) continue
        if (Date.parse(until) <= now) required.add(role as MfaPolicyRole)
        else pending[role as MfaPolicyRole] = until
      }
      return { required: [...required], pending, graceDays: parsed.grace_days }
    },
  })
}

/** Cambia la política. La sociedad la pone el servidor desde el token. */
export function useSetMfaPolicy() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: { roles: MfaPolicyRole[]; graceDays: number }) => {
      const { error } = await getSupabaseClient().rpc('mfa_settings_set', {
        p_required_roles: input.roles,
        p_grace_days: input.graceDays,
      })
      if (error) throw error
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['mfa-policy'] })
      void queryClient.invalidateQueries({ queryKey: MFA_STATUS_KEY })
    },
  })
}

const teamSchema = z.array(z.object({ user_id: z.string(), has_factor: z.boolean(), factors: z.number() }))

/** Quién de la sociedad activa tiene app vinculada (MFA-10). Solo owner/admin. */
export function useMfaTeamStatus(enabled: boolean) {
  return useQuery<Map<string, boolean>>({
    queryKey: ['mfa-team-status'],
    enabled,
    queryFn: async () => {
      const { data, error } = await getSupabaseClient().rpc('mfa_team_status')
      if (error) throw error
      return new Map(teamSchema.parse(data ?? []).map((row) => [row.user_id, row.has_factor]))
    },
  })
}

/** Recuperación por pérdida del dispositivo: quita el factor de un miembro. */
export function useResetMemberMfa() {
  return useMutation({
    mutationFn: async (input: { userId: string; reason: string }) => {
      const { data, error } = await getSupabaseClient().rpc('mfa_reset_member', {
        p_user_id: input.userId,
        p_reason: input.reason.trim(),
      })
      if (error) throw error
      return data
    },
  })
}
