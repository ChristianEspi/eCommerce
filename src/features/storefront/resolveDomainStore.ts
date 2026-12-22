import { isSupabaseConfigured } from '@/shared/lib/env'
import { getSupabaseClient } from '@/shared/lib/supabase'
import { isCustomHost } from './default-store'

/** Más que esto y se arranca como plataforma: la raíz igual lleva a la tienda. */
const TIMEOUT_MS = 5000

/**
 * La tienda dueña del dominio en el que se abrió la app, antes de montar el
 * router. Solo en un dominio propio (nunca en `localhost` ni en el del hosting)
 * y solo si la base lo tiene verificado (`store_slug_for_domain`). Ante
 * cualquier fallo devuelve `null` y la app arranca como plataforma.
 */
export async function resolveDomainStore(host: string = window.location.hostname): Promise<string | null> {
  if (!isSupabaseConfigured || !isCustomHost(host)) return null
  const consulta = (async () => {
    const { data, error } = await getSupabaseClient().rpc('store_slug_for_domain', { p_host: host })
    return !error && typeof data === 'string' && data !== '' ? data : null
  })()
  const plazo = new Promise<null>((resolve) => setTimeout(() => resolve(null), TIMEOUT_MS))
  try {
    return await Promise.race([consulta, plazo])
  } catch {
    return null
  }
}
