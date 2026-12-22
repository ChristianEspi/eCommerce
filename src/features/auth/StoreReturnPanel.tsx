import { Alert, Button, Stack, Typography } from '@mui/material'
import { useEffect, useState } from 'react'
import { useI18n } from '@/shared/i18n/i18n-context'
import { LoadingState } from '@/shared/ui/states'
import { R } from '@/theme/tokens'
import { CTA_SX } from './AuthShell'
import { NOTICE_ACCOUNT, NOTICE_PASSWORD, domainLoginUrl } from './storeReturn'
import { resolveStoreReturn, type StoreReturnKind, type StoreReturnTarget } from './storeReturnApi'

export function StoreReturnPanel({ kind, slug, returnTo }: { kind: StoreReturnKind; slug: string; returnTo: string | null }) {
  const { t } = useI18n()
  const [destino, setDestino] = useState<StoreReturnTarget | null>(null)

  useEffect(() => {
    let vivo = true
    void resolveStoreReturn(kind, slug)
      .catch(() => ({ origin: null, platformPath: null, storeName: null }))
      .then((d) => {
        if (vivo) setDestino(d)
      })
    return () => {
      vivo = false
    }
  }, [kind, slug])

  if (!destino) return <LoadingState label={t('auth.return.checking')} />

  const notice = kind === 'password' ? NOTICE_PASSWORD : NOTICE_ACCOUNT
  const hecho = kind === 'password' ? t('auth.return.passwordDone') : t('auth.return.accountDone')
  const tienda = destino.storeName ?? slug
  const href = destino.origin
    ? domainLoginUrl(destino.origin, notice, returnTo)
    : destino.platformPath
      ? `${destino.platformPath}?${new URLSearchParams({ [notice.name]: notice.value }).toString()}`
      : null

  return (
    <Stack spacing={2}>
      <Alert severity="success" sx={{ borderRadius: `${R.md}px` }}>
        {hecho}
      </Alert>
      {href ? (
        <>
          {destino.origin && (
            <Typography variant="body2" color="text.secondary">
              {t(kind === 'password' ? 'auth.return.backToHint' : 'auth.return.accountHint').replace(
                '{domain}',
                new URL(destino.origin).host,
              )}
            </Typography>
          )}
          <Button href={href} variant="contained" fullWidth sx={CTA_SX}>
            {t('auth.return.backTo').replace('{store}', tienda)}
          </Button>
        </>
      ) : (
        <Typography variant="body2" color="text.secondary">
          {t('auth.return.noStore')}
        </Typography>
      )}
    </Stack>
  )
}
