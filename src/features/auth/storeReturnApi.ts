import { tryGetStorefrontClient, tryGetSupabaseClient } from '@/shared/lib/supabase'

export type StoreReturnKind = 'password' | 'account'

export interface StoreReturnTarget {
  /** `https://<dominio>` al que se puede volver, o `null`. */
  readonly origin: string | null
  /** La tienda no tiene dominio conectado: se vuelve a ella en la plataforma. */
  readonly platformPath: string | null
  readonly storeName: string | null
}

/**
 * A dónde se ofrece volver (DOM-07). TODO sale de la base, nada de la URL:
 *
 *  · Contraseña nueva: `store_return_origin_for_me` (con la sesión), que da el
 *    dominio solo si la cuenta ya es cliente de esa tienda. Si la tienda tiene
 *    dominio pero la persona no es cliente, NO se ofrece la tienda: se queda en
 *    la plataforma y no escribe su contraseña nueva en el dominio de un comercio
 *    con el que no tiene relación.
 *  · Cuenta confirmada: `store_public_origin`. La cuenta se creó en esa tienda y
 *    su contraseña la eligió quien la creó; volver ahí no expone nada nuevo.
 *
 * Después se cierra la sesión SOLO en la plataforma: no queda abierta en un
 * origen que la persona no está usando.
 */
export async function resolveStoreReturn(kind: StoreReturnKind, slug: string): Promise<StoreReturnTarget> {
  const anon = tryGetStorefrontClient()
  const user = tryGetSupabaseClient()
  if (!anon || !user) return { origin: null, platformPath: null, storeName: null }

  const [{ data: tienda }, { data: publico }] = await Promise.all([
    anon.from('public_stores').select('name').eq('slug', slug).maybeSingle(),
    anon.rpc('store_public_origin', { p_store_slug: slug }),
  ])
  const storeName = typeof tienda?.name === 'string' ? tienda.name : null
  const conDominio = typeof publico === 'string' && /^https:\/\/[a-z0-9.-]+$/.test(publico) ? publico : null

  let origin: string | null = null
  if (kind === 'account') {
    origin = conDominio
  } else if (conDominio) {
    const { data } = await user.rpc('store_return_origin_for_me', { p_store_slug: slug })
    origin = typeof data === 'string' && data === conDominio ? data : null
  }
  await user.auth.signOut({ scope: 'local' })
  // Sin dominio conectado, la tienda vive en la plataforma: se vuelve a su login.
  const platformPath = storeName && !conDominio ? `/s/${slug}/login` : null
  return { origin, platformPath, storeName }
}
