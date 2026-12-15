import { Alert, Dialog, DialogContent, DialogTitle, Stack, Typography } from '@mui/material'
import { useEffect, useState } from 'react'
import { useI18n } from '@/shared/i18n/i18n-context'
import { GhostButton, PrimaryButton } from '@/shared/ui/buttons'
import { useFeedback } from '@/shared/ui/feedback-context'
import { LoadingState } from '@/shared/ui/states'
import { StatusChip } from '@/shared/ui/StatusChip'
import { MfaCodeForm } from './MfaCodeForm'
import { MfaEnrollPanel } from './MfaEnrollPanel'
import {
  getVerifiedTotp,
  mfaErrorKey,
  removeTotpFactor,
  useInvalidateMfaStatus,
  useMfaStatus,
  type TotpFactor,
} from './mfaApi'

type Step = 'overview' | 'enroll' | 'confirmRemove' | 'confirmReplace'

/**
 * «Verificación en dos pasos» desde el menú de la cuenta: activarla, cambiar de
 * celular o desactivarla.
 *
 * Quitar o cambiar el factor pide el código ANTES (verificación reciente del
 * estándar): una sesión abierta en un equipo ajeno no debe poder apagar la
 * protección. Si el rol de la persona está obligado, desactivar no se ofrece:
 * solo cambiar de app.
 */
export function TwoFactorDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n()
  const feedback = useFeedback()
  const status = useMfaStatus()
  const refresh = useInvalidateMfaStatus()
  const [factor, setFactor] = useState<TotpFactor | null | undefined>(undefined)
  const [step, setStep] = useState<Step>('overview')
  const [error, setError] = useState<string | null>(null)

  const load = () => {
    setFactor(undefined)
    getVerifiedTotp()
      .then(setFactor)
      .catch((cause: unknown) => {
        setFactor(null)
        setError(t(mfaErrorKey(cause)))
      })
  }

  useEffect(() => {
    if (!open) return
    setStep('overview')
    setError(null)
    load()
    // `load` solo depende de `t`; se recarga al abrir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const finish = (message: string) => {
    refresh()
    feedback.notify(message, 'success')
    setStep('overview')
    load()
  }

  const removeCurrent = async (thenEnroll: boolean) => {
    if (!factor) return
    try {
      await removeTotpFactor(factor.id)
      if (thenEnroll) setStep('enroll')
      else finish(t('mfa.dialog.disabled'))
    } catch (cause) {
      setError(t(mfaErrorKey(cause)))
    }
  }

  const roleRequired = status.data?.role_required ?? false

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="mfa-dialog-title">
      <DialogTitle id="mfa-dialog-title">{t('mfa.dialog.title')}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 0.5 }}>
          <Typography sx={{ fontSize: 13.5, color: 'var(--muted)' }}>{t('mfa.dialog.intro')}</Typography>
          {error && <Alert severity="error" role="alert">{error}</Alert>}

          {factor === undefined && <LoadingState />}

          {factor !== undefined && step === 'overview' && (
            <Stack spacing={2}>
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <Typography sx={{ fontWeight: 700 }}>{t('mfa.dialog.status')}</Typography>
                {factor ? (
                  <StatusChip tone="success" label={t('mfa.dialog.on')} />
                ) : (
                  <StatusChip tone="default" label={t('mfa.dialog.off')} />
                )}
              </Stack>
              {roleRequired && <Alert severity="info">{t('mfa.dialog.roleRequired')}</Alert>}
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                {!factor && <PrimaryButton onClick={() => setStep('enroll')}>{t('mfa.dialog.enable')}</PrimaryButton>}
                {factor && (
                  <GhostButton onClick={() => setStep('confirmReplace')}>{t('mfa.dialog.replace')}</GhostButton>
                )}
                {factor && !roleRequired && (
                  <GhostButton onClick={() => setStep('confirmRemove')}>{t('mfa.dialog.disable')}</GhostButton>
                )}
                <GhostButton onClick={onClose}>{t('common.close')}</GhostButton>
              </Stack>
            </Stack>
          )}

          {step === 'enroll' && (
            <MfaEnrollPanel onDone={() => finish(t('mfa.dialog.enabled'))} onCancel={() => setStep('overview')} />
          )}

          {(step === 'confirmRemove' || step === 'confirmReplace') && factor && (
            <Stack spacing={1.5}>
              <Typography>{t('mfa.dialog.confirmWithCode')}</Typography>
              <MfaCodeForm
                factorId={factor.id}
                submitLabel={step === 'confirmRemove' ? t('mfa.dialog.disable') : t('mfa.dialog.replace')}
                onVerified={() => removeCurrent(step === 'confirmReplace')}
              />
              <GhostButton onClick={() => setStep('overview')}>{t('common.cancel')}</GhostButton>
            </Stack>
          )}
        </Stack>
      </DialogContent>
    </Dialog>
  )
}
