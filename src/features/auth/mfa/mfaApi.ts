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
  required: z.boolean(),
  satisfied: z.boolean(),
})
export type MfaStatus = z.infer<typeof mfaStatusSchema>

export const MFA_STATUS_KEY = ['mfa-status'] as const

/**
 * Estado MFA del usuario en su sociedad activa. La clave incluye el `aal` de la
 * sesión: al pasar el reto, Supabase emite un token nuevo en AAL2 y la consulta
 * se repite sola.
 */
export function useMfaStatus() {
  const { session, status } = useSessionContext()
  const aal = String(sessionClaims(session).aal ?? 'aal1')
  return useQuery<MfaStatus>({
    queryKey: [...MFA_STATUS_KEY, session?.user?.id ?? null, aal],
    enabled: status === 'authenticated' && Boolean(session),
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
}

export interface EnrollmentStart {
  factorId: string
  /** SVG como data URI, listo para un <img>. */
  qrCode: string
  /** Clave para escribir a mano si la cámara no lee el QR. */
  secret: string
}

/** El factor TOTP verificado del usuario, si tiene uno. */
export async function getVerifiedTotp(): Promise<TotpFactor | null> {
  const { data, error } = await getSupabaseClient().auth.mfa.listFactors()
  if (error) throw error
  const factor = data?.totp?.find((f) => f.status === 'verified')
  return factor ? { id: factor.id, status: 'verified', friendlyName: factor.friendly_name ?? null } : null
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

const policySchema = z.object({ required_roles: z.array(z.enum(MFA_POLICY_ROLES)) })

/** Roles obligados en la sociedad activa. Sin fila = ninguno. */
export function useMfaPolicy(companyId: string | null) {
  return useQuery<MfaPolicyRole[]>({
    queryKey: ['mfa-policy', companyId],
    enabled: Boolean(companyId),
    queryFn: async () => {
      const { data, error } = await getSupabaseClient()
        .from('mfa_settings')
        .select('required_roles')
        .eq('company_id', companyId as string)
        .maybeSingle()
      if (error) throw error
      return data ? policySchema.parse(data).required_roles : []
    },
  })
}

/** Cambia la política. La sociedad la pone el servidor desde el token. */
export function useSetMfaPolicy() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (roles: MfaPolicyRole[]) => {
      const { error } = await getSupabaseClient().rpc('mfa_settings_set', { p_required_roles: roles })
      if (error) throw error
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['mfa-policy'] })
      void queryClient.invalidateQueries({ queryKey: MFA_STATUS_KEY })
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
