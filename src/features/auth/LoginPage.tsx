import { zodResolver } from '@hookform/resolvers/zod'
import VisibilityOffRoundedIcon from '@mui/icons-material/VisibilityOffRounded'
import VisibilityRoundedIcon from '@mui/icons-material/VisibilityRounded'
import {
  Alert,
  Box,
  Button,
  IconButton,
  InputAdornment,
  Stack,
} from '@mui/material'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link as RouterLink, Navigate, useLocation } from 'react-router-dom'
import { z } from 'zod'
import { useI18n } from '@/shared/i18n/i18n-context'
import type { MessageKey } from '@/shared/i18n/messages'
import { Field } from '@/shared/ui/Field'
import { LoadingState } from '@/shared/ui/states'
import { R } from '@/theme/tokens'
import { AuthShell, CTA_SX, FieldLabel, ROUNDED_FIELD_SX } from './AuthShell'
import { AuthActionError, signInWithPassword } from './authApi'
import { PASSWORD_MAX_LENGTH } from './passwordPolicy'
import { returnPathFrom, storefrontSlugOf } from './returnTo'
import { NOTICE_ACCOUNT, NOTICE_PASSWORD } from './storeReturn'
import { domainStoreSlug, storeHref } from '@/features/storefront/storeHref'
import { useSessionContext } from './session-context'

const schema = z.object({
  email: z.string().min(1, 'auth.required.email').max(254, 'auth.invalid.email').email('auth.invalid.email'),
  password: z.string().min(1, 'auth.required.password').max(PASSWORD_MAX_LENGTH, 'sfHelp.auth.error.passwordTooLong'),
})

type FormValues = z.infer<typeof schema>

/**
 * Login de suite. La pantalla no decide a dónde va el usuario después: fija la
 * sesión y deja que el guard de tenant resuelva backoffice u onboarding, que es
 * lo único que sabe si esa cuenta ya tiene espacio.
 *
 * **Desde una tienda (N02).** Si se llegó con un `from` de vitrina
 * (`/s/:slug/...`, por estado de navegación o por `?from=`), la vuelta es ESA
 * ruta y no `/app`; la acción secundaria deja de ser «crea la tienda de tu
 * empresa» —que no es lo que busca quien compra— y pasa a «crea tu cuenta» en
 * esa tienda. «¿Olvidaste tu contraseña?» conserva la vuelta. Todo `from` pasa
 * por el guard de rutas internas: ni otro dominio ni `/\otro.com`.
 */
export function LoginPage() {
  const { t } = useI18n()
  const { status } = useSessionContext()
  const location = useLocation()
  const [showPassword, setShowPassword] = useState(false)
  const [serverError, setServerError] = useState<MessageKey | null>(null)

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', password: '' },
  })

  if (status === 'loading') return <LoadingState />
  if (status === 'recovery') return <Navigate to="/nueva-clave" replace />
  // `startsWith('/')` no basta: `/\evil.com` empieza por `/` y el navegador
  // la resuelve a OTRO DOMINIO (P16-SaaS). `returnPathFrom` hace la misma
  // pregunta bien, para el estado y para la URL.
  // En el dominio propio de un comercio, `/login` es el de SUS compradores: sin
  // destino declarado vuelve a la portada de la tienda, nunca al panel.
  const from = returnPathFrom(location.state, location.search) ?? (domainStoreSlug() ? '/' : null)
  const storeSlug = storefrontSlugOf(from)
  // DOM-07: se vuelve aquí desde la plataforma después de cambiar la clave o
  // confirmar la cuenta. Solo un aviso: no trae ni correo ni sesión.
  const query = new URLSearchParams(location.search)
  const notice: MessageKey | null =
    query.get(NOTICE_PASSWORD.name) === NOTICE_PASSWORD.value
      ? 'auth.notice.passwordUpdated'
      : query.get(NOTICE_ACCOUNT.name) === NOTICE_ACCOUNT.value
        ? 'auth.notice.accountConfirmed'
        : null
  if (status === 'authenticated') return <Navigate to={from ?? '/app'} replace />

  async function onSubmit(values: FormValues) {
    setServerError(null)
    try {
      await signInWithPassword(values.email, values.password)
    } catch (error) {
      setServerError(error instanceof AuthActionError ? error.key : 'auth.error.generic')
    }
  }

  const fieldError = (key: keyof FormValues) => {
    const message = errors[key]?.message
    return message ? t(message as MessageKey) : undefined
  }

  return (
    <AuthShell
      title={t('auth.title')}
      subtitle={t('auth.subtitle')}
      secondary={
        storeSlug ? (
          <Box
            component={RouterLink}
            to={storeHref(storeSlug, '/register')}
            state={{ from }}
            sx={{ fontWeight: 600, color: 'var(--accent-deep)' }}
          >
            {t('auth.secondaryStore')}
          </Box>
        ) : (
          <Box component={RouterLink} to="/onboarding" sx={{ fontWeight: 600, color: 'var(--accent-deep)' }}>
            {t('auth.secondary')}
          </Box>
        )
      }
    >
      <Box component="form" onSubmit={handleSubmit(onSubmit)} noValidate>
        {notice && !serverError && (
          <Alert severity="success" sx={{ mb: 2, borderRadius: `${R.md}px` }}>
            {t(notice)}
          </Alert>
        )}
        {serverError && (
          <Alert severity="error" sx={{ mb: 2, borderRadius: `${R.md}px` }}>
            {t(serverError)}
          </Alert>
        )}

        <Stack spacing={2.25}>
          <Box>
            <FieldLabel htmlFor="login-email">{t('auth.email')}</FieldLabel>
            <Field
              id="login-email"
              type="email"
              rule="email"
              fullWidth
              autoComplete="email"
              error={Boolean(errors.email)}
              helperText={fieldError('email')}
              sx={ROUNDED_FIELD_SX}
              {...register('email')}
            />
          </Box>

          <Box>
            <FieldLabel htmlFor="login-password">{t('auth.password')}</FieldLabel>
            <Field
              id="login-password"
              maxLength={PASSWORD_MAX_LENGTH}
              type={showPassword ? 'text' : 'password'}
              fullWidth
              autoComplete="current-password"
              error={Boolean(errors.password)}
              helperText={fieldError('password')}
              sx={ROUNDED_FIELD_SX}
              InputProps={{
                endAdornment: (
                  <InputAdornment position="end">
                    <IconButton
                      onClick={() => setShowPassword((v) => !v)}
                      edge="end"
                      aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                    >
                      {showPassword ? (
                        <VisibilityOffRoundedIcon fontSize="small" />
                      ) : (
                        <VisibilityRoundedIcon fontSize="small" />
                      )}
                    </IconButton>
                  </InputAdornment>
                ),
              }}
              {...register('password')}
            />
            <Box sx={{ textAlign: 'right', mt: 0.75 }}>
              <Box
                component={RouterLink}
                to="/recuperar"
                state={storeSlug ? { from } : undefined}
                sx={{ fontSize: 12.5, fontWeight: 600, color: 'var(--accent-deep)' }}
              >
                {t('auth.forgot')}
              </Box>
            </Box>
          </Box>

          <Button type="submit" variant="contained" fullWidth disabled={isSubmitting} sx={CTA_SX}>
            {t('auth.submit')}
          </Button>
        </Stack>
      </Box>
    </AuthShell>
  )
}
