import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { getStorefrontClient } from '@/shared/lib/supabase'
import { isSupabaseConfigured } from '@/shared/lib/env'
import { liveDomainPath } from '@/shared/seo/canonical-origin'
import { isStorePreview } from './previewBridge'

/**
 * Dominio propio en la vitrina (DOM-08, 2026-12-15).
 *
 * Si la tienda tiene su dominio VERIFICADO y CONECTADO (`store_public_origin`,
 * que solo responde en ese caso), la vitrina:
 *  1. declara el canonical y `og:url` en ese dominio, se esté viendo donde se
 *     esté (contexto `CanonicalOriginContext`);
 *  2. si se abre desde otra dirección —la URL de la plataforma—, manda a la
 *     misma página en su dominio.
 *
 * No es un 301 de HTTP: el hosting estático de Amplify no puede decidirlo por
 * tienda. Es una redirección inmediata en el navegador más el canonical, que los
 * buscadores tratan como equivalentes.
 *
 * Excepciones a la redirección: la vista previa del taller de diseño (corre en
 * un iframe del backoffice) y `?sin_redireccion=1`, para que el operador pueda
 * ver la tienda en la URL de la plataforma.
 */
export const NO_REDIRECT_PARAM = 'sin_redireccion'

export function useStoreLiveOrigin(slug: string | undefined): string | null {
  const query = useQuery({
    queryKey: ['storefront', 'live-origin', slug ?? ''],
    enabled: Boolean(slug) && isSupabaseConfigured,
    staleTime: 5 * 60 * 1000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await getStorefrontClient().rpc('store_public_origin', { p_store_slug: slug as string })
      if (error) return null
      return typeof data === 'string' && /^https:\/\/[a-z0-9.-]+$/.test(data) ? data : null
    },
  })
  return query.data ?? null
}

/** ¿Hay que llevar al visitante al dominio de la tienda? Puro, para probarlo. */
export function redirectTarget(
  liveOrigin: string | null,
  here: { origin: string; pathname: string; search: string; hash: string },
  preview: boolean,
): string | null {
  if (!liveOrigin || preview) return null
  if (here.origin === liveOrigin) return null
  const params = new URLSearchParams(here.search)
  if (params.get(NO_REDIRECT_PARAM) === '1') return null
  return `${liveOrigin}${liveDomainPath(here.pathname)}${here.search}${here.hash}`
}

export function useRedirectToLiveDomain(liveOrigin: string | null): void {
  useEffect(() => {
    if (typeof window === 'undefined') return
    const target = redirectTarget(liveOrigin, window.location, isStorePreview())
    if (target) window.location.replace(target)
  }, [liveOrigin])
}
