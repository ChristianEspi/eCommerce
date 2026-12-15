import { Alert, Stack, TextField } from '@mui/material'
import { useEffect, useState, type FormEvent } from 'react'
import { useI18n } from '@/shared/i18n/i18n-context'
import { PrimaryButton } from '@/shared/ui/buttons'
import { getVerifiedTotp, mfaErrorKey, TOTP_CODE, verifyTotpCode } from './mfaApi'

/**
 * Campo de 6 dígitos + verificar. Lo usan el reto al entrar, el alta (con el
 * factor recién creado) y los cambios sensibles que piden «verificación
 * reciente» (quitar tu factor, recuperar a un miembro).
 *
 * Sin `factorId` busca el factor verificado del usuario. El código no se guarda
 * en ningún sitio: vive en el estado del campo y se descarta al verificar.
 */
export function MfaCodeForm({
  factorId,
  submitLabel,
  onVerified,
  autoFocus = true,
}: {
  factorId?: string
  submitLabel: string
  onVerified: () => void | Promise<void>
  autoFocus?: boolean
}) {
  const { t } = useI18n()
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [resolvedId, setResolvedId] = useState<string | null>(factorId ?? null)

  useEffect(() => {
    if (factorId) {
      setResolvedId(factorId)
      return
    }
    let active = true
    getVerifiedTotp()
      .then((factor) => {
        if (!active) return
        if (factor) setResolvedId(factor.id)
        else setError(t('mfa.error.noFactor'))
      })
      .catch((cause: unknown) => active && setError(t(mfaErrorKey(cause))))
    return () => {
      active = false
    }
  }, [factorId, t])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!TOTP_CODE.test(code)) {
      setError(t('mfa.error.format'))
      return
    }
    if (!resolvedId) return
    setBusy(true)
    setError(null)
    try {
      await verifyTotpCode(resolvedId, code)
      setCode('')
      await onVerified()
    } catch (cause) {
      setError(t(mfaErrorKey(cause)))
      setCode('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Stack component="form" noValidate onSubmit={submit} spacing={2}>
      <TextField
        label={t('mfa.code.label')}
        value={code}
        onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
        autoFocus={autoFocus}
        autoComplete="one-time-code"
        helperText={t('mfa.code.help')}
        slotProps={{
          htmlInput: {
            inputMode: 'numeric',
            pattern: '[0-9]*',
            maxLength: 6,
            'aria-invalid': Boolean(error),
            style: { letterSpacing: '0.4em', fontVariantNumeric: 'tabular-nums' },
          },
        }}
      />
      {error && (
        <Alert severity="error" role="alert">
          {error}
        </Alert>
      )}
      <PrimaryButton type="submit" disabled={busy || !resolvedId || code.length !== 6}>
        {submitLabel}
      </PrimaryButton>
    </Stack>
  )
}
