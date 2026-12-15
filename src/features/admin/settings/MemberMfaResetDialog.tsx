import { Alert, Dialog, DialogContent, DialogTitle, Stack, TextField, Typography } from '@mui/material'
import { useState } from 'react'
import { MfaCodeForm } from '@/features/auth/mfa/MfaCodeForm'
import { mfaErrorKey, useMfaStatus, useResetMemberMfa } from '@/features/auth/mfa/mfaApi'
import { useI18n } from '@/shared/i18n/i18n-context'
import { GhostButton } from '@/shared/ui/buttons'
import { useFeedback } from '@/shared/ui/feedback-context'

/**
 * Recuperación por pérdida del dispositivo (`mfa_reset_member`, MFA fase 2).
 *
 * Antes de quitarle el factor a alguien hay que verificarlo por OTRO canal (una
 * llamada, en persona) y escribir cómo: queda en la auditoría. Luego quien
 * recupera confirma con SU código —la base exige un reto TOTP de hace menos de
 * 15 minutos—, así que solo puede hacerlo quien ya tiene la verificación activa.
 */
export function MemberMfaResetDialog({
  member,
  onClose,
}: {
  member: { userId: string; email: string } | null
  onClose: () => void
}) {
  const { t } = useI18n()
  const { notify } = useFeedback()
  const status = useMfaStatus()
  const reset = useResetMemberMfa()
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const reasonOk = reason.trim().length >= 10 && reason.trim().length <= 300

  const close = () => {
    setReason('')
    setError(null)
    onClose()
  }

  const confirm = async () => {
    if (!member) return
    setError(null)
    try {
      await reset.mutateAsync({ userId: member.userId, reason })
      notify(t('mfa.reset.done').replace('{email}', member.email), 'success')
      close()
    } catch (cause) {
      setError(t(mfaErrorKey(cause)))
    }
  }

  return (
    <Dialog open={Boolean(member)} onClose={close} fullWidth maxWidth="sm" aria-labelledby="mfa-reset-title">
      <DialogTitle id="mfa-reset-title">{t('mfa.reset.title')}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 0.5 }}>
          <Typography>{t('mfa.reset.intro').replace('{email}', member?.email ?? '')}</Typography>
          <Alert severity="warning">{t('mfa.reset.effects')}</Alert>

          {status.data && !status.data.has_factor ? (
            <Alert severity="info">{t('mfa.reset.needOwnFactor')}</Alert>
          ) : (
            <>
              <TextField
                label={t('mfa.reset.reason')}
                helperText={t('mfa.reset.reasonHelp')}
                value={reason}
                onChange={(event) => setReason(event.target.value.slice(0, 300))}
                multiline
                minRows={2}
                required
              />
              {error && <Alert severity="error" role="alert">{error}</Alert>}
              {reasonOk && (
                <Stack spacing={1}>
                  <Typography sx={{ fontWeight: 700 }}>{t('mfa.reset.confirmWithCode')}</Typography>
                  <MfaCodeForm submitLabel={t('mfa.reset.submit')} onVerified={confirm} autoFocus={false} />
                </Stack>
              )}
            </>
          )}
          <GhostButton onClick={close}>{t('common.cancel')}</GhostButton>
        </Stack>
      </DialogContent>
    </Dialog>
  )
}
