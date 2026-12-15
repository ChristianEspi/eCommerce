import { Alert, Checkbox, FormControlLabel, FormGroup, Stack, Typography } from '@mui/material'
import { useEffect, useState } from 'react'
import {
  MFA_POLICY_ROLES,
  mfaErrorKey,
  useMfaPolicy,
  useSetMfaPolicy,
  type MfaPolicyRole,
} from '@/features/auth/mfa/mfaApi'
import { useI18n } from '@/shared/i18n/i18n-context'
import type { MessageKey } from '@/shared/i18n/messages'
import { PrimaryButton } from '@/shared/ui/buttons'
import { useFeedback } from '@/shared/ui/feedback-context'
import { ErrorState, LoadingState } from '@/shared/ui/states'

/**
 * Qué roles DEBEN usar verificación en dos pasos en esta sociedad (activación
 * por grupos del estándar EBIM de MFA). Vacío = nadie obligado; quien la activa
 * por su cuenta queda protegido igual.
 *
 * Lo guarda `mfa_settings_set`, que exige owner/admin y no deja que te obligues
 * a ti mismo sin haber pasado el código (te quedarías fuera en el acto).
 */
export function MfaPolicySection({ companyId, canManage }: { companyId: string | null; canManage: boolean }) {
  const { t } = useI18n()
  const { notify } = useFeedback()
  const policy = useMfaPolicy(companyId)
  const save = useSetMfaPolicy()
  const [selected, setSelected] = useState<MfaPolicyRole[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (policy.data) setSelected(policy.data)
  }, [policy.data])

  if (policy.isPending) return <LoadingState />
  if (policy.isError) return <ErrorState error={policy.error} onRetry={() => void policy.refetch()} />

  const dirty = [...selected].sort().join() !== [...policy.data].sort().join()
  const toggle = (role: MfaPolicyRole) =>
    setSelected((current) => (current.includes(role) ? current.filter((r) => r !== role) : [...current, role]))

  const submit = async () => {
    setError(null)
    try {
      await save.mutateAsync(selected)
      notify(t('mfa.policy.saved'), 'success')
    } catch (cause) {
      setError(t(mfaErrorKey(cause)))
    }
  }

  return (
    <Stack spacing={2}>
      <Typography sx={{ fontSize: 13.5, color: 'var(--muted)' }}>{t('mfa.policy.intro')}</Typography>
      <FormGroup aria-label={t('mfa.policy.rolesLabel')}>
        {MFA_POLICY_ROLES.map((role) => (
          <FormControlLabel
            key={role}
            control={
              <Checkbox checked={selected.includes(role)} onChange={() => toggle(role)} disabled={!canManage || save.isPending} />
            }
            label={t(`mfa.policy.role.${role}` as MessageKey)}
          />
        ))}
      </FormGroup>
      <Alert severity="info">{t('mfa.policy.ownRoleHint')}</Alert>
      {error && <Alert severity="error" role="alert">{error}</Alert>}
      {canManage && (
        <PrimaryButton onClick={() => void submit()} disabled={!dirty || save.isPending} sx={{ alignSelf: 'flex-start' }}>
          {t('mfa.policy.save')}
        </PrimaryButton>
      )}
    </Stack>
  )
}
