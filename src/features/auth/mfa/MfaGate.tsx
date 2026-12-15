import { Link, Stack, Typography } from '@mui/material'
import type { ReactNode } from 'react'
import { useI18n } from '@/shared/i18n/i18n-context'
import { ErrorState, LoadingState } from '@/shared/ui/states'
import { AuthShell } from '../AuthShell'
import { useSessionContext } from '../session-context'
import { MfaCodeForm } from './MfaCodeForm'
import { MfaEnrollPanel } from './MfaEnrollPanel'
import { useInvalidateMfaStatus, useMfaStatus } from './mfaApi'

/**
 * Puerta del segundo factor, entre «hay sesión» y «hay tenant».
 *
 * Va ANTES del `TenantProvider` a propósito: con una sesión AAL1 que no cumple,
 * la base ya no devuelve la membresía, y sin esta puerta el backoffice diría
 * «no tienes acceso» en vez de pedir el código.
 *
 * Una sesión que no cumple solo puede: ingresar el código (si tiene factor),
 * vincular la app (si su rol lo exige y no tiene), leer la ayuda o salir. Es la
 * regla del estándar: «si falta el factor obligatorio, permite alta, ayuda y
 * salida».
 *
 * Esto es la puerta de la UI, no la frontera: la RLS y las Edge Functions
 * exigen AAL2 por su cuenta.
 */
export function MfaGate({ children }: { children: ReactNode }) {
  const status = useMfaStatus()
  const refresh = useInvalidateMfaStatus()
  const { t } = useI18n()

  if (status.isPending) return <LoadingState />
  if (status.isError) return <ErrorState error={status.error} onRetry={() => void status.refetch()} />
  if (status.data.satisfied) return <>{children}</>

  if (status.data.has_factor) {
    return (
      <MfaScreen title={t('mfa.challenge.title')} subtitle={t('mfa.challenge.subtitle')}>
        <MfaCodeForm submitLabel={t('mfa.challenge.submit')} onVerified={refresh} />
      </MfaScreen>
    )
  }

  return (
    <MfaScreen title={t('mfa.required.title')} subtitle={t('mfa.required.subtitle')}>
      <MfaEnrollPanel onDone={refresh} />
    </MfaScreen>
  )
}

/** La anatomía del login (contrato §4.5) con la ayuda y la salida siempre a la vista. */
function MfaScreen({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  const { t } = useI18n()
  const { signOut } = useSessionContext()
  return (
    <AuthShell
      title={title}
      subtitle={subtitle}
      secondary={
        <Stack spacing={1}>
          <Typography sx={{ fontSize: 13, color: 'var(--muted)' }}>{t('mfa.help.lostDevice')}</Typography>
          <Link component="button" type="button" onClick={() => void signOut()} sx={{ alignSelf: 'flex-start' }}>
            {t('mfa.signOut')}
          </Link>
        </Stack>
      }
    >
      {children}
    </AuthShell>
  )
}
