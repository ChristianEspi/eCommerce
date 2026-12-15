import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded'
import { Alert, Box, IconButton, Stack, Tooltip, Typography } from '@mui/material'
import { useEffect, useRef, useState } from 'react'
import { useI18n } from '@/shared/i18n/i18n-context'
import { GhostButton } from '@/shared/ui/buttons'
import { LoadingState } from '@/shared/ui/states'
import { MfaCodeForm } from './MfaCodeForm'
import { mfaErrorKey, recordMfaEvent, removeTotpFactor, startTotpEnrollment, type EnrollmentStart } from './mfaApi'

/**
 * Alta del factor: QR (o clave para escribir a mano) y primer código.
 *
 * El factor nace SIN verificar y solo cuenta cuando el primer código es bueno:
 * así nadie queda «protegido» por una app que en realidad no tiene el secreto.
 * Si la persona cancela, el factor a medias se borra.
 *
 * El alta arranca una sola vez aunque React monte dos veces en desarrollo: dos
 * altas seguidas chocarían por el nombre del factor.
 */
export function MfaEnrollPanel({
  onDone,
  onCancel,
  deviceName,
}: {
  onDone: () => void | Promise<void>
  onCancel?: () => void
  /** Nombre del dispositivo (MFA-05). Sin él, el nombre de la app. */
  deviceName?: string
}) {
  const { t } = useI18n()
  const [enrollment, setEnrollment] = useState<EnrollmentStart | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true
    startTotpEnrollment(deviceName?.trim() || t('mfa.factorName'))
      .then(setEnrollment)
      .catch((cause: unknown) => setError(t(mfaErrorKey(cause))))
    // El nombre se fija al abrir el panel: cambiarlo después no reinicia el alta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t])

  const cancel = async () => {
    if (enrollment) await removeTotpFactor(enrollment.factorId).catch(() => undefined)
    onCancel?.()
  }

  const copySecret = async () => {
    if (!enrollment) return
    try {
      await navigator.clipboard.writeText(enrollment.secret)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  if (error) {
    return (
      <Stack spacing={2}>
        <Alert severity="error" role="alert">{error}</Alert>
        {onCancel && <GhostButton onClick={onCancel}>{t('common.cancel')}</GhostButton>}
      </Stack>
    )
  }
  if (!enrollment) return <LoadingState />

  return (
    <Stack spacing={2.5}>
      <Stack spacing={0.75}>
        <Typography sx={{ fontWeight: 700 }}>{t('mfa.enroll.step1')}</Typography>
        <Typography sx={{ fontSize: 13.5, color: 'var(--muted)' }}>{t('mfa.enroll.step1Help')}</Typography>
      </Stack>

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ alignItems: { sm: 'center' } }}>
        <Box
          component="img"
          src={enrollment.qrCode}
          alt={t('mfa.enroll.qrAlt')}
          sx={{
            width: 176,
            height: 176,
            p: 1,
            bgcolor: 'var(--qr-bg)',
            border: '1px solid var(--border)',
            borderRadius: 1,
            alignSelf: { xs: 'center', sm: 'auto' },
          }}
        />
        <Stack spacing={0.75} sx={{ minWidth: 0 }}>
          <Typography sx={{ fontSize: 13, color: 'var(--muted)' }}>{t('mfa.enroll.manual')}</Typography>
          <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
            <Typography
              data-testid="mfa-secret"
              sx={{ fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: 14, wordBreak: 'break-all' }}
            >
              {enrollment.secret}
            </Typography>
            <Tooltip title={copied ? t('mfa.enroll.copied') : t('mfa.enroll.copy')}>
              <IconButton size="small" onClick={() => void copySecret()} aria-label={t('mfa.enroll.copy')}>
                <ContentCopyRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>
        </Stack>
      </Stack>

      <Stack spacing={0.75}>
        <Typography sx={{ fontWeight: 700 }}>{t('mfa.enroll.step2')}</Typography>
        <MfaCodeForm
          factorId={enrollment.factorId}
          submitLabel={t('mfa.enroll.submit')}
          onVerified={async () => {
            await recordMfaEvent('factor_added')
            await onDone()
          }}
          autoFocus={false}
        />
      </Stack>

      {onCancel && <GhostButton onClick={() => void cancel()}>{t('common.cancel')}</GhostButton>}
    </Stack>
  )
}
