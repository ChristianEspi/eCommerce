import { Alert, Checkbox, FormControlLabel, FormGroup, MenuItem, Stack, Typography } from '@mui/material'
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
import { formatCalendarDate } from '@/shared/lib/format'
import { PrimaryButton } from '@/shared/ui/buttons'
import { useFeedback } from '@/shared/ui/feedback-context'
import { SelectField } from '@/shared/ui/SelectField'
import { ErrorState, LoadingState } from '@/shared/ui/states'

/** Plazos de gracia que se ofrecen (MFA-04). La base admite de 0 a 30 días. */
const GRACE_OPTIONS = [0, 3, 7, 14, 30] as const

/**
 * Qué roles DEBEN usar verificación en dos pasos en esta sociedad (activación
 * por grupos del estándar EBIM de MFA). Vacío = nadie obligado; quien la activa
 * por su cuenta queda protegido igual.
 *
 * Días de gracia: un rol que se marca nuevo puede recibir un plazo para que la
 * gente vincule su app sin que el cambio la deje fuera de golpe. Mientras dura,
 * el rol aparece con su fecha; vencido, se exige solo.
 *
 * Lo guarda `mfa_settings_set`, que exige owner/admin y no deja que te obligues
 * a ti mismo YA sin haber pasado el código (con plazo, sí).
 */
export function MfaPolicySection({ companyId, canManage }: { companyId: string | null; canManage: boolean }) {
  const { t, locale } = useI18n()
  const { notify } = useFeedback()
  const policy = useMfaPolicy(companyId)
  const save = useSetMfaPolicy()
  const [selected, setSelected] = useState<MfaPolicyRole[]>([])
  const [graceDays, setGraceDays] = useState(0)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!policy.data) return
    setSelected([...policy.data.required, ...(Object.keys(policy.data.pending) as MfaPolicyRole[])])
    setGraceDays(policy.data.graceDays)
  }, [policy.data])

  if (policy.isPending) return <LoadingState />
  if (policy.isError) return <ErrorState error={policy.error} onRetry={() => void policy.refetch()} />

  const saved = [...policy.data.required, ...(Object.keys(policy.data.pending) as MfaPolicyRole[])]
  const dirty = [...selected].sort().join() !== [...saved].sort().join() || graceDays !== policy.data.graceDays
  const toggle = (role: MfaPolicyRole) =>
    setSelected((current) => (current.includes(role) ? current.filter((r) => r !== role) : [...current, role]))

  const submit = async () => {
    setError(null)
    try {
      await save.mutateAsync({ roles: selected, graceDays })
      notify(t('mfa.policy.saved'), 'success')
    } catch (cause) {
      setError(t(mfaErrorKey(cause)))
    }
  }

  const label = (role: MfaPolicyRole) => {
    const until = policy.data.pending[role]
    const base = t(`mfa.policy.role.${role}` as MessageKey)
    return until && selected.includes(role)
      ? `${base} — ${t('mfa.policy.from').replace('{date}', formatCalendarDate(until.slice(0, 10), 'day', locale))}`
      : base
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
            label={label(role)}
          />
        ))}
      </FormGroup>
      <SelectField
        label={t('mfa.policy.grace')}
        value={graceDays}
        onChange={(event) => setGraceDays(Number(event.target.value))}
        disabled={!canManage || save.isPending}
        helperText={t('mfa.policy.graceHelp')}
        sx={{ maxWidth: 320 }}
      >
        {GRACE_OPTIONS.map((days) => (
          <MenuItem key={days} value={days}>
            {days === 0 ? t('mfa.policy.graceNone') : t('mfa.policy.graceDays').replace('{n}', String(days))}
          </MenuItem>
        ))}
      </SelectField>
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
