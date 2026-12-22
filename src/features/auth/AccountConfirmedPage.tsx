import { Alert, Box } from '@mui/material'
import { useEffect, useState } from 'react'
import { Link as RouterLink, Navigate, useLocation } from 'react-router-dom'
import { useI18n } from '@/shared/i18n/i18n-context'
import { LoadingState } from '@/shared/ui/states'
import { R } from '@/theme/tokens'
import { AuthShell } from './AuthShell'
import { returnPathFrom } from './returnTo'
import { StoreReturnPanel } from './StoreReturnPanel'
import { storeParamOf } from './storeReturn'
import { useSessionContext } from './session-context'

/**
 * Confirmación de una cuenta creada en el DOMINIO PROPIO de una tienda (DOM-07).
 *
 * El enlace del correo termina aquí, en la plataforma, con la sesión que emite
 * Supabase al confirmar. Se ofrece volver a la tienda a entrar (la sesión de la
 * plataforma se cierra en `StoreReturnPanel`). Sin `?tienda=` válido no hay
 * nada que hacer aquí: se va al inicio.
 */
export function AccountConfirmedPage() {
  const { t } = useI18n()
  const { status } = useSessionContext()
  const location = useLocation()
  const tienda = storeParamOf(location.search)
  // El panel cierra la sesión de la plataforma al terminar: desde que la hubo,
  // se sigue mostrando el panel y no «el enlace caducó».
  const [conSesion, setConSesion] = useState(false)
  useEffect(() => {
    if (status === 'authenticated') setConSesion(true)
  }, [status])

  if (!tienda) return <Navigate to="/" replace />
  if (status === 'loading' || (status === 'authenticated' && !conSesion)) return <LoadingState />
  const caducado = !conSesion && status === 'anonymous'

  return (
    <AuthShell
      title={caducado ? t('auth.forgot.title') : t('auth.return.accountDone')}
      subtitle=""
      secondary={
        caducado ? (
          <Box component={RouterLink} to="/recuperar" sx={{ fontWeight: 600, color: 'var(--accent-deep)' }}>
            {t('auth.reset.requestAgain')}
          </Box>
        ) : undefined
      }
    >
      {caducado ? (
        <Alert severity="warning" sx={{ borderRadius: `${R.md}px` }}>
          {t('auth.error.linkExpired')}
        </Alert>
      ) : (
        <StoreReturnPanel kind="account" slug={tienda} returnTo={returnPathFrom(null, location.search, 'returnTo')} />
      )}
    </AuthShell>
  )
}
