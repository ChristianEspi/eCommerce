import { internalPathOr } from '@/domain/href'
import { domainStoreSlug, platformUrl } from '@/features/storefront/storeHref'

/**
 * Acceso de compradores desde el dominio propio (DOM-07, opción B, 2026-12-22).
 *
 * El dominio del comercio NO está en las URL permitidas de Supabase Auth (QA-01):
 * si lo estuviera, el comercio podría recibir en su dominio los tokens de una
 * cuenta ajena pidiendo su recuperación. Por eso, en el dominio propio, los
 * enlaces de correo terminan SIEMPRE en la plataforma
 * (`<plataforma>/nueva-clave?tienda=<slug>`), y desde ahí la persona vuelve al
 * dominio SIN sesión, a entrar con su contraseña. Ningún token llega al dominio.
 */

/** Pantalla de la plataforma donde termina la confirmación de una cuenta nueva. */
export const ACCOUNT_CONFIRMED_PATH = '/cuenta-confirmada'

/** Parámetros que el login del dominio entiende para avisar de lo que pasó. */
export const NOTICE_PASSWORD = { name: 'clave', value: 'actualizada' } as const
export const NOTICE_ACCOUNT = { name: 'cuenta', value: 'confirmada' } as const

/** Falta `VITE_PLATFORM_URL` en un dominio propio: no hay a dónde mandar el enlace. */
export class PlatformUrlMissingError extends Error {
  constructor() {
    super('VITE_PLATFORM_URL no está configurada')
    this.name = 'PlatformUrlMissingError'
  }
}

/**
 * La URL de vuelta de un correo de Auth.
 *
 * En la plataforma, la de siempre: este mismo origen. En el dominio de un
 * comercio, la plataforma con `?tienda=<slug>` y la ruta interna a la que volver.
 * `returnTo` pasa por `internalPathOr`: nunca otro dominio.
 */
export function authEmailRedirect(
  path: string,
  returnTo: string | null,
  here: { origin: string; host: string } = window.location,
  slug: string | null = domainStoreSlug(),
  base: string | null = platformUrl(undefined, here.host),
): string {
  const vuelta = returnTo === null ? '' : internalPathOr(returnTo, '')
  if (slug === null) {
    return `${here.origin}${path}${vuelta ? `?returnTo=${encodeURIComponent(vuelta)}` : ''}`
  }
  if (!base) throw new PlatformUrlMissingError()
  const params = new URLSearchParams({ tienda: slug })
  if (vuelta) params.set('returnTo', vuelta)
  return `${base}${path}?${params.toString()}`
}

/** `?tienda=` válido de la URL, o `null`. Solo elige la TIENDA, nunca el dominio. */
export function storeParamOf(search: string): string | null {
  const slug = new URLSearchParams(search).get('tienda')
  return slug && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length <= 63 ? slug : null
}

/**
 * El login del dominio de la tienda, con el aviso y la ruta a la que seguir.
 * `origin` sale de la BASE (`store_return_origin_for_me` / `store_public_origin`).
 */
export function domainLoginUrl(
  origin: string,
  notice: { name: string; value: string },
  returnTo: string | null,
): string {
  const params = new URLSearchParams({ [notice.name]: notice.value })
  const vuelta = returnTo === null ? '' : internalPathOr(returnTo, '')
  if (vuelta) params.set('from', vuelta)
  return `${origin}/login?${params.toString()}`
}
