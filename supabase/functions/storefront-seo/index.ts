/**
 * storefront-seo — `sitemap.xml` y `robots.txt` por tienda (P15-SaaS).
 *
 * Cableado puro: resuelve la tienda por SLUG, pide catálogo y páginas con el
 * cliente **anónimo** y delega el texto a `_shared/seo/sitemap.ts`, que es
 * donde están las decisiones y los tests.
 *
 * Tres reglas que esta función no puede romper:
 *
 *  1. **Nada de `service_role`.** Lee con `anonClient`, exactamente igual que
 *     la vitrina. Lo que puede publicar es lo que ya publica el catálogo: si
 *     mañana una policy cambia, el sitemap cambia con ella. Con `service_role`
 *     un despiste aquí publicaría en Google el catálogo sin publicar de un
 *     tenant, y eso no lo arregla revisar el código: hay que hacerlo imposible.
 *  2. **El tenant sale del SLUG de la URL**, resuelto contra `public_stores`,
 *     que solo devuelve tiendas activas. Ni `store_id`, ni `organization_id`,
 *     ni `company_id` se aceptan de nadie.
 *  3. **El origen se valida.** Llega de la petición y sirve para construir URLs
 *     absolutas: sin comprobarlo, cualquiera podría hacer que el sitemap de un
 *     tenant apuntase a su propio dominio.
 *
 * Rutas (`/functions/v1/storefront-seo/...`):
 *   GET  /s/:slug/sitemap.xml
 *   GET  /s/:slug/robots.txt
 *   GET  /sitemap.xml          (dominio propio, por la regla del hosting)
 *
 * `/sitemap.xml` (2026-12-22): en el dominio de un comercio el hosting
 * (Amplify) reescribe `https://<dominio>/sitemap.xml` hacia aquí. La tienda NO
 * sale de la petición: sale de la BASE, que solo responde por un dominio
 * verificado y conectado (`store_slug_for_domain` + `store_public_origin`).
 * De la petición solo se toman candidatos (`forwardedHosts`).
 *
 * Abierta sin JWT (`verify_jwt = false`, D-18 · contenido público): la piden
 * buscadores, que no mandan clave. Solo lee con `anonClient` lo que la
 * vitrina ya publica; `edge-auth-verify.test.ts` impide que use service_role.
 */
import { corsHeaders, PUBLIC_ORIGINS } from '../_shared/cors.ts'
import { forwardedHosts, normalizeOrigin, renderRobots, renderSitemap } from '../_shared/seo/sitemap.ts'
import { anonClient } from '../_runtime/clients.ts'
import { edgeSecurityHeaders } from '../_shared/securityHeaders.ts'

/** Techo de filas que se piden al catálogo. Coherente con `SITEMAP_MAX_URLS`. */
const PRODUCT_LIMIT = 5_000

/** Un sitemap no cambia por minuto y lo pide un robot: se puede cachear. */
const CACHE = 'public, max-age=3600, s-maxage=21600'

/**
 * El de `/sitemap.xml` depende del dominio de la visita, y la URL es la misma
 * para todos: una caché compartida podría servir el sitemap de una tienda en el
 * dominio de otra. Solo la caché del propio buscador.
 */
const CACHE_BY_HOST = 'private, max-age=3600'

function textResponse(
  body: string,
  contentType: string,
  status: number,
  headers: Record<string, string>,
  cacheControl: string = CACHE,
): Response {
  return new Response(body, {
    status,
    headers: {
      ...headers,
      // Cacheable: el sitemap trae su propio `Cache-Control` mas abajo, asi que
      // el `no-store` del resto del borde no puede entrar aqui (P16-SaaS).
      ...edgeSecurityHeaders({ cacheable: true }),
      'Content-Type': contentType,
      'Cache-Control': status === 200 ? cacheControl : 'no-store',
      // Nada de este contenido depende de quién pregunte.
      'X-Robots-Tag': 'noindex',
    },
  })
}

Deno.serve(async (request: Request) => {
  const cors = corsHeaders(request.headers.get('origin'), {
    // Sitemap y robots: contenido publico que no depende de quien pregunta.
    allowedOrigins: PUBLIC_ORIGINS,
    methods: ['GET', 'OPTIONS'],
  })
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (request.method !== 'GET') {
    return textResponse('Method Not Allowed', 'text/plain; charset=utf-8', 405, cors)
  }

  const url = new URL(request.url)
  // 2026-12-15 (DOM-08): el ORIGEN de las URLs ya no sale de `x-forwarded-host`.
  // Lo manda quien quiera, y con `s-maxage` de 6 h se podía dejar cacheado un
  // sitemap con un dominio ajeno. El dominio del comercio sale de la BASE
  // (`store_public_origin`, solo verificado y conectado), más abajo.
  const fallbackOrigin = normalizeOrigin(request.headers.get('origin')) ?? normalizeOrigin(url.origin)

  const supabase = anonClient()

  // `/sitemap.xml` del dominio propio, reescrito por el hosting.
  if (/\/sitemap\.xml$/.test(url.pathname) && !/\/s\/[^/]+\/sitemap\.xml$/.test(url.pathname)) {
    return await domainSitemap(request, supabase, cors)
  }

  const match = url.pathname.match(/\/s\/([^/]+)\/(sitemap\.xml|robots\.txt)$/)
  if (!match) return textResponse('Not Found', 'text/plain; charset=utf-8', 404, cors)

  const storeSlug = decodeURIComponent(match[1])
  const what = match[2]

  // La tienda tiene que EXISTIR y estar activa. `public_stores` ya filtra
  // `status = 'active'`: un slug que no resuelve responde 404, no un sitemap
  // vacío que el buscador guardaría como válido.
  const { data: store, error } = await supabase
    .from('public_stores')
    .select('store_id, slug')
    .eq('slug', storeSlug)
    .maybeSingle()

  if (error || !store) return textResponse('Not Found', 'text/plain; charset=utf-8', 404, cors)

  // El dominio propio de la tienda, si ya sirve su vitrina; si no, el de siempre.
  const { data: canonical } = await supabase.rpc('store_public_origin', { p_store_slug: store.slug })
  const ownOrigin = normalizeOrigin(typeof canonical === 'string' ? canonical : null)
  const origin = ownOrigin ?? fallbackOrigin
  if (!origin) return textResponse('Bad Request', 'text/plain; charset=utf-8', 400, cors)
  // En su dominio la tienda es el sitio: rutas sin `/s/<slug>` (DOM-08).
  const ownDomain = ownOrigin !== null

  if (what === 'robots.txt') {
    return textResponse(
      renderRobots({ origin, storeSlug: store.slug, ownDomain }),
      'text/plain; charset=utf-8',
      200,
      cors,
    )
  }

  const xml = await buildSitemap(supabase, store, origin, ownDomain)
  return textResponse(xml, 'application/xml; charset=utf-8', 200, cors)
})

type AnonClient = ReturnType<typeof anonClient>

/** El XML de una tienda: catálogo y páginas publicados, leídos como la vitrina. */
async function buildSitemap(
  supabase: AnonClient,
  store: { store_id: string; slug: string },
  origin: string,
  ownDomain: boolean,
): Promise<string> {
  const [{ data: products }, { data: pages }] = await Promise.all([
    supabase
      .from('public_products')
      .select('slug, published_at')
      .eq('store_id', store.store_id)
      .order('published_at', { ascending: false })
      .limit(PRODUCT_LIMIT),
    // Las páginas del CMS salen de la misma función que alimenta el menú de la
    // vitrina: sin `content.cms` devuelve lista vacía y el sitemap se queda con
    // la portada y el catálogo. Se degrada, no se rompe.
    supabase.rpc('store_navigation_for_slug', { p_store_slug: store.slug }),
  ])

  return renderSitemap({
    origin,
    ownDomain,
    storeSlug: store.slug,
    products: (products ?? []) as { slug: string; published_at: string | null }[],
    pages: (pages ?? []) as { slug: string }[],
  })
}

/**
 * `https://<dominio>/sitemap.xml`: la tienda dueña del dominio de la visita.
 *
 * Un candidato vale solo si la base lo tiene como dominio VERIFICADO de una
 * tienda activa (`store_slug_for_domain`) y además CONECTADO, es decir, si
 * `store_public_origin` de esa tienda es exactamente `https://<candidato>`.
 * Sin candidato válido, 404: nada de adivinar ni de un sitemap por defecto.
 */
async function domainSitemap(request: Request, supabase: AnonClient, cors: Record<string, string>): Promise<Response> {
  const candidatos = forwardedHosts(request.headers)
  for (const host of candidatos) {
    const { data: slug } = await supabase.rpc('store_slug_for_domain', { p_host: host })
    if (typeof slug !== 'string' || slug === '') continue
    const { data: canonical } = await supabase.rpc('store_public_origin', { p_store_slug: slug })
    const origin = normalizeOrigin(typeof canonical === 'string' ? canonical : null)
    if (origin !== `https://${host}`) continue
    const { data: store } = await supabase.from('public_stores').select('store_id, slug').eq('slug', slug).maybeSingle()
    if (!store) continue
    const xml = await buildSitemap(supabase, store, origin, true)
    return textResponse(xml, 'application/xml; charset=utf-8', 200, cors, CACHE_BY_HOST)
  }
  // Para diagnosticar la regla del hosting: qué dominio llegó (nunca secretos).
  console.log(JSON.stringify({ evento: 'sitemap_dominio_sin_tienda', candidatos, host: request.headers.get('host') }))
  return textResponse('Not Found', 'text/plain; charset=utf-8', 404, cors)
}
