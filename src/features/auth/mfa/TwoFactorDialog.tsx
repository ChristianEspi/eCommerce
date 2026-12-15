import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'
import PhoneIphoneRoundedIcon from '@mui/icons-material/PhoneIphoneRounded'
import {
  Alert,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import { useEffect, useState } from 'react'
import { useI18n } from '@/shared/i18n/i18n-context'
import { formatCalendarDate } from '@/shared/lib/format'
import { GhostButton, PrimaryButton } from '@/shared/ui/buttons'
import { useFeedback } from '@/shared/ui/feedback-context'
import { LoadingState } from '@/shared/ui/states'
import { StatusChip } from '@/shared/ui/StatusChip'
import { MfaCodeForm } from './MfaCodeForm'
import { MfaEnrollPanel } from './MfaEnrollPanel'
import {
  listVerifiedTotp,
  mfaErrorKey,
  recordMfaEvent,
  removeTotpFactor,
  useInvalidateMfaStatus,
  useMfaStatus,
  type TotpFactor,
} from './mfaApi'

type Step = { kind: 'overview' } | { kind: 'name' } | { kind: 'enroll'; name: string } | { kind: 'remove'; factor: TotpFactor }

/**
 * «Verificación en dos pasos» desde el menú de la cuenta (MFA-05).
 *
 * Lista los dispositivos con su nombre y fecha, deja agregar otro (un segundo
 * celular de respaldo) y quitar cualquiera. Quitar pide antes el código de un
 * dispositivo que siga activo (verificación reciente del estándar): una sesión
 * abierta en un equipo ajeno no debe poder apagar la protección. Si el rol de la
 * persona está obligado, no se ofrece quitar el ÚLTIMO dispositivo.
 */
export function TwoFactorDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, locale } = useI18n()
  const { notify } = useFeedback()
  const status = useMfaStatus()
  const refresh = useInvalidateMfaStatus()
  const [factors, setFactors] = useState<TotpFactor[] | undefined>(undefined)
  const [step, setStep] = useState<Step>({ kind: 'overview' })
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)

  const load = () => {
    setFactors(undefined)
    listVerifiedTotp()
      .then(setFactors)
      .catch((cause: unknown) => {
        setFactors([])
        setError(t(mfaErrorKey(cause)))
      })
  }

  useEffect(() => {
    if (!open) return
    setStep({ kind: 'overview' })
    setError(null)
    load()
    // `load` solo depende de `t`; se recarga al abrir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const finish = (message: string) => {
    refresh()
    notify(message, 'success')
    setStep({ kind: 'overview' })
    load()
  }

  const remove = async (factor: TotpFactor) => {
    try {
      await removeTotpFactor(factor.id)
      await recordMfaEvent('factor_removed')
      finish(t('mfa.dialog.removed').replace('{name}', factor.friendlyName ?? t('mfa.factorName')))
    } catch (cause) {
      setError(t(mfaErrorKey(cause)))
    }
  }

  const roleRequired = status.data?.role_required ?? false
  const list = factors ?? []
  const canRemove = !roleRequired || list.length > 1
  const startName = () => {
    setName(list.length === 0 ? t('mfa.dialog.defaultName') : '')
    setStep({ kind: 'name' })
  }

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="mfa-dialog-title">
      <DialogTitle id="mfa-dialog-title">{t('mfa.dialog.title')}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 0.5 }}>
          <Typography sx={{ fontSize: 13.5, color: 'var(--muted)' }}>{t('mfa.dialog.intro')}</Typography>
          {error && <Alert severity="error" role="alert">{error}</Alert>}

          {factors === undefined && <LoadingState />}

          {factors !== undefined && step.kind === 'overview' && (
            <Stack spacing={2}>
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <Typography sx={{ fontWeight: 700 }}>{t('mfa.dialog.status')}</Typography>
                {list.length > 0 ? (
                  <StatusChip tone="success" label={t('mfa.dialog.on')} />
                ) : (
                  <StatusChip tone="default" label={t('mfa.dialog.off')} />
                )}
              </Stack>
              {roleRequired && <Alert severity="info">{t('mfa.dialog.roleRequired')}</Alert>}

              {list.length > 0 && (
                <List dense aria-label={t('mfa.dialog.devices')} sx={{ border: '1px solid var(--border)', borderRadius: 1 }}>
                  {list.map((factor) => (
                    <ListItem
                      key={factor.id}
                      secondaryAction={
                        canRemove && (
                          <Tooltip title={t('mfa.dialog.remove')}>
                            <IconButton
                              edge="end"
                              aria-label={t('mfa.dialog.removeNamed').replace('{name}', factor.friendlyName ?? '')}
                              onClick={() => setStep({ kind: 'remove', factor })}
                            >
                              <DeleteOutlineRoundedIcon />
                            </IconButton>
                          </Tooltip>
                        )
                      }
                    >
                      <ListItemIcon sx={{ minWidth: 36 }}>
                        <PhoneIphoneRoundedIcon fontSize="small" />
                      </ListItemIcon>
                      <ListItemText
                        primary={factor.friendlyName ?? t('mfa.factorName')}
                        secondary={
                          factor.createdAt
                            ? t('mfa.dialog.since').replace('{date}', formatCalendarDate(factor.createdAt.slice(0, 10), 'day', locale))
                            : undefined
                        }
                      />
                    </ListItem>
                  ))}
                </List>
              )}

              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                <PrimaryButton onClick={startName}>
                  {list.length === 0 ? t('mfa.dialog.enable') : t('mfa.dialog.addDevice')}
                </PrimaryButton>
                <GhostButton onClick={onClose}>{t('common.close')}</GhostButton>
              </Stack>
            </Stack>
          )}

          {step.kind === 'name' && (
            <Stack spacing={1.5}>
              <TextField
                label={t('mfa.dialog.deviceName')}
                helperText={t('mfa.dialog.deviceNameHelp')}
                value={name}
                onChange={(event) => setName(event.target.value.slice(0, 40))}
                autoFocus
              />
              <Stack direction="row" spacing={1}>
                <PrimaryButton disabled={!name.trim()} onClick={() => setStep({ kind: 'enroll', name: name.trim() })}>
                  {t('mfa.dialog.continue')}
                </PrimaryButton>
                <GhostButton onClick={() => setStep({ kind: 'overview' })}>{t('common.cancel')}</GhostButton>
              </Stack>
            </Stack>
          )}

          {step.kind === 'enroll' && (
            <MfaEnrollPanel
              deviceName={step.name}
              onDone={() => finish(t('mfa.dialog.enabled'))}
              onCancel={() => setStep({ kind: 'overview' })}
            />
          )}

          {step.kind === 'remove' && (
            <Stack spacing={1.5}>
              <Typography>
                {t('mfa.dialog.confirmRemove').replace('{name}', step.factor.friendlyName ?? t('mfa.factorName'))}
              </Typography>
              {/* El código sale de OTRO dispositivo si lo hay: quien quita un celular
                  perdido no tiene su código, pero sí el del de respaldo. */}
              <MfaCodeForm
                factorId={list.find((f) => f.id !== step.factor.id)?.id ?? step.factor.id}
                submitLabel={t('mfa.dialog.remove')}
                onVerified={() => remove(step.factor)}
              />
              <GhostButton onClick={() => setStep({ kind: 'overview' })}>{t('common.cancel')}</GhostButton>
            </Stack>
          )}
        </Stack>
      </DialogContent>
    </Dialog>
  )
}
