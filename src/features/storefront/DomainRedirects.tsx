import { useEffect } from 'react'
import { Button } from '@mui/material'
import { Navigate, useLocation, useParams } from 'react-router-dom'
import { useI18n } from '@/shared/i18n/i18n-context'
import { EmptyState } from '@/shared/ui/states'
import { domainStoreSlug, platformPathFor, platformUrl, storeHref } from './storeHref'

/**
 * `/admin`, `/app`, `/onboarding` y `/api` en el dominio de un comercio.
 *
 * El panel NO se sirve en el dominio del comercio: ese DNS lo controla él, y
 * una copia del panel ahí podría quedarse con contraseñas y códigos de MFA de
 * su personal si un día apunta el dominio a otro sitio. Se lleva a la
 * plataforma (`VITE_PLATFORM_URL`) conservando la ruta; `/admin` es `/app`.
 */
export function PlatformRedirect() {
  const { t } = useI18n()
  const { pathname, search, hash } = useLocation()
  const base = platformUrl()
  const target = base ? `${base}${platformPathFor(pathname)}${search}${hash}` : null

  useEffect(() => {
    if (target) window.location.replace(target)
  }, [target])

  return (
    <EmptyState
      title={target ? t('domain.admin.redirecting') : t('domain.admin.title')}
      description={target ? undefined : t('domain.admin.body')}
      action={
        target ? (
          <Button href={target} variant="contained">
            {t('domain.admin.go')}
          </Button>
        ) : undefined
      }
    />
  )
}

/**
 * `/s/:slug/...` en el dominio de un comercio (enlaces viejos, correos ya
 * enviados): la tienda del dominio pasa a su URL limpia; otra tienda se abre
 * en la plataforma, que es donde vive.
 */
export function LegacyStoreRedirect() {
  const { storeSlug = '' } = useParams<{ storeSlug: string }>()
  const { pathname, search, hash } = useLocation()
  const rest = pathname.replace(/^\/s\/[^/]+/, '')

  if (storeSlug === domainStoreSlug()) {
    return <Navigate to={`${storeHref(storeSlug, rest)}${search}${hash}`} replace />
  }
  return <PlatformRedirect />
}
