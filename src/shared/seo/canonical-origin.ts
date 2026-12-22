import { createContext, useContext } from 'react'

/**
 * Origen del canonical de la vitrina (DOM-08, 2026-12-15).
 *
 * Una tienda con dominio propio verificado y conectado declara su canonical en
 * ESE dominio aunque la página se esté viendo en la URL de la plataforma: así el
 * buscador no indexa dos copias de la misma tienda. Sin dominio, `null`, y se
 * usa el origen de la página, como siempre.
 *
 * Contexto en archivo aparte (y no junto a su proveedor) por la regla de
 * fast-refresh de Vite, como la sesión y el i18n.
 */
export const CanonicalOriginContext = createContext<string | null>(null)

export function useCanonicalOrigin(): string | null {
  return useContext(CanonicalOriginContext)
}

/**
 * La ruta de la vitrina en su dominio propio: ahí la tienda ES el sitio
 * (`storeHref`), así que `/s/<slug>/cart` es `/cart` y la portada es `/`.
 */
export function liveDomainPath(pathname: string): string {
  const rest = pathname.replace(/^\/s\/[^/?#]+/, '')
  return rest === '' ? '/' : rest.startsWith('/') ? rest : `/${rest}`
}
