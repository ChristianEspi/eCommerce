/**
 * Rutas de la vitrina con dominio propio (2026-12-16).
 *
 * En la URL de la plataforma cada tienda vive en `/s/:slug`. En el dominio de
 * un comercio (`www.cliente.pe`) la tienda ES el sitio: la portada es `/`, el
 * carrito `/cart`, y el panel no se sirve ahí (`/admin` lleva a la plataforma).
 *
 * El dominio se resuelve UNA vez, antes de montar el router (`main.tsx`), y no
 * cambia mientras la página esté abierta: por eso es estado de módulo y no de
 * React. Sin dominio propio todo funciona como siempre (`/s/:slug`).
 */
import { useParams } from 'react-router-dom'
import { PLATFORM_URL } from '@/shared/lib/env'

let domainSlug: string | null = null

/** Lo llama el arranque con la tienda dueña del dominio, o `null`. */
export function setDomainStore(slug: string | null): void {
  domainSlug = slug
}

/** La tienda dueña del dominio en el que corre la app, o `null`. */
export function domainStoreSlug(): string | null {
  return domainSlug
}

/**
 * Ruta de una página de la vitrina.
 *
 * `rest` empieza por `/`, `?` o `#`, o es vacío (portada). En el dominio de esa
 * misma tienda se omite el prefijo; nunca devuelve `//…`, que el navegador
 * leería como otro dominio.
 */
export function storeHref(slug: string | null | undefined, rest = ''): string {
  const s = slug ?? ''
  if (domainSlug !== null && s === domainSlug) {
    if (rest === '') return '/'
    return rest.startsWith('/') ? rest : `/${rest}`
  }
  return `/s/${s}${rest}`
}

/** El slug de la tienda de la ruta actual: el de la URL, o el del dominio. */
export function useStoreSlug(): string | undefined {
  const { storeSlug } = useParams<{ storeSlug: string }>()
  return storeSlug ?? domainSlug ?? undefined
}

/** Rutas del dominio de un comercio que NO son de su vitrina. */
const PLATFORM_PATHS = /^\/(?:login|recuperar|nueva-clave|app|admin|onboarding|api)(?:[/?#]|$)/

/**
 * El slug si la ruta interna es de la vitrina: `/s/:slug/...` en cualquier
 * sitio, o cualquier ruta propia en el dominio del comercio.
 */
export function storeSlugOfPath(path: string): string | null {
  const legacy = /^\/s\/([a-z0-9][a-z0-9-]{0,62})(?:[/?#]|$)/.exec(path)
  if (legacy) return legacy[1] ?? null
  if (domainSlug !== null && path.startsWith('/') && !PLATFORM_PATHS.test(path)) return domainSlug
  return null
}

/**
 * La ruta de la vitrina SIN el prefijo de tienda: `/s/x/cart` y `/cart` dan
 * `/cart`; la portada da `''`. Para reglas que miran «qué página es».
 */
export function storeRelativePath(pathname: string): string {
  const legacy = /^\/s\/[^/]+(.*)$/.exec(pathname)
  if (legacy) return legacy[1] ?? ''
  return domainSlug !== null ? (pathname === '/' ? '' : pathname) : pathname
}

/**
 * URL del panel en la plataforma, de `VITE_PLATFORM_URL`. Solo https (o
 * localhost) y nunca el host actual, para no entrar en un bucle. `null` si no
 * está configurada.
 */
export function platformUrl(
  raw: string = PLATFORM_URL,
  currentHost: string = typeof window === 'undefined' ? '' : window.location.host,
): string | null {
  if (!raw) return null
  try {
    const url = new URL(raw)
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
    if (url.protocol !== 'https:' && !local) return null
    if (url.host === currentHost) return null
    return url.origin
  } catch {
    return null
  }
}

/** `/admin/x` → `/app/x`: el panel vive en `/app`. Lo demás se mantiene. */
export function platformPathFor(pathname: string): string {
  if (pathname === '/admin' || pathname.startsWith('/admin/')) return `/app${pathname.slice('/admin'.length)}`
  return pathname
}
