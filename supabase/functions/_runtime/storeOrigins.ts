/**
 * CORS de la vitrina con el dominio propio de una tienda (DOM-06, 2026-12-15).
 *
 * La lista fija `EBIM_STOREFRONT_ORIGINS` no puede conocer los dominios de los
 * comercios. Para un origen que no está en ella, la función pregunta a la base
 * (`store_origin_allowed`): solo vale `https://<dominio>` de una tienda activa
 * con el dominio verificado y conectado. Cualquier otro origen sigue sin
 * Allow-Origin. Con caché por instancia (`cachedOriginCheck`).
 */
import { cachedOriginCheck } from '../_shared/cors.ts'
import { anonClient } from './clients.ts'

export const isStoreDomainOrigin = cachedOriginCheck(async (origin: string) => {
  const { data, error } = await anonClient().rpc('store_origin_allowed', { p_origin: origin })
  return !error && data === true
})
