import { Alert, Stack, TextField } from '@mui/material'
import { useEffect, useState, type FormEvent } from 'react'
import { useI18n } from '@/shared/i18n/i18n-context'
import { PrimaryButton } from '@/shared/ui/buttons'
import { getVerifiedTotp, mfaErrorKey, TOTP_CODE, verifyTotpCode } from './mfaApi'

/**
 * Intentos fallidos seguidos antes de pausar el formulario (MFA-06). Supabase
 * limita además en el servidor; esto evita que la pantalla invite a probar al
 * azar y le dice a la persona qué pasa.
 */
export const MAX_FAILED_ATTEMPTS = 5
export const LOCK_SECONDS = 60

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
  const [failures, setFailures] = useState(0)
  const [lockedUntil, setLockedUntil] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const locked = lockedUntil !== null && now < lockedUntil

  // Cuenta atrás mientras dura la pausa.
  useEffect(() => {
    if (lockedUntil === null) return
    const timer = setInterval(() => {
      const current = Date.now()
      setNow(current)
      if (current >= lockedUntil) {
        setLockedUntil(null)
        setFailures(0)
        setError(null)
      }
    }, 1000)
    return () => clearInterval(timer)
  }, [lockedUntil])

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
    if (!resolvedId || locked) return
    setBusy(true)
    setError(null)
    try {
      await verifyTotpCode(resolvedId, code)
      setCode('')
      setFailures(0)
      await onVerified()
    } catch (cause) {
      setCode('')
      const key = mfaErrorKey(cause)
      const next = key === 'mfa.error.invalidCode' ? failures + 1 : failures
      setFailures(next)
      if (next >= MAX_FAILED_ATTEMPTS) {
        const until = Date.now() + LOCK_SECONDS * 1000
        setNow(Date.now())
        setLockedUntil(until)
        setError(t('mfa.error.locked').replace('{s}', String(LOCK_SECONDS)))
      } else {
        setError(t(key))
      }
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
        disabled={locked}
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
      <PrimaryButton type="submit" disabled={busy || locked || !resolvedId || code.length !== 6}>
        {locked
          ? t('mfa.code.wait').replace('{s}', String(Math.max(1, Math.ceil(((lockedUntil ?? now) - now) / 1000))))
          : submitLabel}
      </PrimaryButton>
    </Stack>
  )
}
