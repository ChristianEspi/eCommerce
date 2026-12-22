import { test, expect, type BrowserContext, type Page } from '@playwright/test'

/**
 * Dominio propio de punta a punta en un navegador de verdad (DOM-10).
 *
 * ## Qué se prueba
 *
 * Lo que ve el COMPRADOR cuando la tienda ya tiene su dominio verificado y
 * conectado:
 *  1. desde la URL de la plataforma (`/s/<slug>/…`) se le lleva a la misma
 *     página en el dominio, con la ruta LIMPIA (DOM-08);
 *  2. `?sin_redireccion=1` deja ver la tienda en la plataforma, pero el
 *     canonical ya apunta al dominio;
 *  3. en el dominio la tienda ES el sitio: portada en `/`, enlaces sin
 *     `/s/<slug>`, canonical en el dominio, y los enlaces viejos
 *     `/s/<slug>/cart` pasan a `/cart`;
 *  4. el panel NO se sirve en el dominio del comercio: `/admin` no enseña el
 *     login del backoffice.
 *
 * ## Cómo, sin DNS
 *
 * Un dominio de verdad necesita DNS, certificado y el hosting conectado, y eso
 * no cabe en una prueba repetible. Aquí el navegador cree que está en
 * `https://www.tienda-e2e.pe`: cada petición a ese origen se sirve desde el
 * servidor de desarrollo local. De la base solo se simulan las DOS respuestas
 * que dicen «esta tienda tiene ese dominio verificado y conectado»
 * (`store_slug_for_domain` y `store_public_origin`); el catálogo, la portada y
 * el resto llegan reales de QAS, como en el golden path.
 *
 * La verificación DNS y la conexión (`domain-verify`, `domain-reverify`) se
 * prueban en `supabase/tests/domain-edge.test.ts` y
 * `supabase/tests/custom-domain-hardening.test.ts`, contra la base.
 */
const SLUG = 'miquimica'
const DOMINIO = 'https://www.tienda-e2e.pe'
/** El servidor de desarrollo de la prueba (`E2E_PORT`, como `playwright.config.ts`). */
const LOCAL = `http://localhost:${process.env.E2E_PORT ?? '5173'}`

/** Cabeceras para que el navegador acepte la respuesta simulada de otro origen. */
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
}

/**
 * Simula una función RPC de Supabase que devuelve un texto.
 * Responde también la comprobación previa (OPTIONS) del navegador.
 */
async function simularRpc(context: BrowserContext, nombre: string, valor: string | null) {
  await context.route(`**/rest/v1/rpc/${nombre}*`, async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS })
      return
    }
    await route.fulfill({
      status: 200,
      headers: { ...CORS, 'content-type': 'application/json' },
      body: JSON.stringify(valor),
    })
  })
}

/** El dominio del comercio lo sirve la app local: misma app, otro origen. */
async function servirDominio(context: BrowserContext) {
  await context.route(`${DOMINIO}/**`, async (route) => {
    const url = new URL(route.request().url())
    const respuesta = await route.fetch({ url: `${LOCAL}${url.pathname}${url.search}` })
    await route.fulfill({ response: respuesta })
  })
}

async function canonical(page: Page): Promise<string | null> {
  return page.locator('link[rel="canonical"]').getAttribute('href')
}

test.describe('dominio propio (DOM-10)', () => {
  test.beforeEach(async ({ context }) => {
    await servirDominio(context)
    await simularRpc(context, 'store_slug_for_domain', SLUG)
    await simularRpc(context, 'store_public_origin', DOMINIO)
  })

  test('desde la plataforma lleva a la misma página en el dominio, con la ruta limpia', async ({ page }) => {
    await page.goto(`/s/${SLUG}/cart?origen=correo#resumen`)
    await page.waitForURL(`${DOMINIO}/**`)
    expect(page.url()).toBe(`${DOMINIO}/cart?origen=correo#resumen`)
    // Ya en el dominio, la tienda se sirve ahí y no vuelve a redirigir.
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 20_000 })
    expect(new URL(page.url()).origin).toBe(DOMINIO)
  })

  test('la portada en la plataforma lleva a la raíz del dominio', async ({ page }) => {
    await page.goto(`/s/${SLUG}`)
    await page.waitForURL(`${DOMINIO}/**`)
    expect(page.url()).toBe(`${DOMINIO}/`)
  })

  test('con ?sin_redireccion=1 se queda en la plataforma, pero el canonical va al dominio', async ({ page }) => {
    await page.goto(`/s/${SLUG}?sin_redireccion=1`)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => canonical(page), { timeout: 15_000 }).toBe(`${DOMINIO}/`)
    expect(page.url()).toContain(`${new URL(LOCAL).host}/s/${SLUG}`)
  })

  test('en el dominio la tienda es el sitio: portada en /, enlaces y canonical sin /s/<slug>', async ({ page }) => {
    await page.goto(`${DOMINIO}/`)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 20_000 })
    expect(page.url()).toBe(`${DOMINIO}/`)
    await expect.poll(() => canonical(page), { timeout: 15_000 }).toBe(`${DOMINIO}/`)

    const ficha = page.locator('a[href*="/product/"]').first()
    await expect(ficha).toBeVisible({ timeout: 20_000 })
    const href = (await ficha.getAttribute('href')) ?? ''
    expect(href).toMatch(/^\/product\//)
    expect(href).not.toContain('/s/')

    // La ficha también declara su canonical en el dominio, con la ruta limpia.
    await page.goto(`${DOMINIO}${href}`)
    await expect.poll(() => canonical(page), { timeout: 15_000 }).toBe(`${DOMINIO}${href.split(/[?#]/)[0]}`)
  })

  test('un enlace viejo /s/<slug>/cart en el dominio pasa a /cart', async ({ page }) => {
    await page.goto(`${DOMINIO}/s/${SLUG}/cart`)
    await page.waitForURL(`${DOMINIO}/cart`)
    expect(new URL(page.url()).pathname).toBe('/cart')
  })

  test('el panel no se sirve en el dominio del comercio: /admin lleva a la plataforma', async ({ page }) => {
    await page.goto(`${DOMINIO}/admin`)
    // `VITE_PLATFORM_URL` es el servidor local (playwright.config.ts): /admin → /app allí.
    // Encadena /admin → plataforma /app → su login: se mira a dónde acaba, no cada salto.
    await expect
      .poll(() => new URL(page.url()).origin, { timeout: 20_000 })
      .toBe(new URL(LOCAL).origin)
    expect(new URL(page.url()).pathname).toMatch(/^\/(app|login)/)
  })

  test('DOM-07: recuperar la contraseña en el dominio manda el enlace a la PLATAFORMA', async ({ context, page }) => {
    let redirectTo: string | null = null
    // Ningún correo de verdad: se captura la petición a Auth y se responde bien.
    await context.route('**/auth/v1/recover*', async (route) => {
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: CORS })
        return
      }
      redirectTo = new URL(route.request().url()).searchParams.get('redirect_to')
      await route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: '{}' })
    })
    await page.goto(`${DOMINIO}/recuperar`)
    await page.getByLabel('Correo corporativo').fill('comprador-e2e@example.com')
    await page.getByRole('button', { name: 'Enviar enlace' }).click()
    await expect(page.getByText(/Si ese correo tiene una cuenta/)).toBeVisible({ timeout: 20_000 })
    expect(redirectTo).not.toBeNull()
    const destino = new URL(redirectTo as unknown as string)
    expect(destino.origin).toBe(new URL(LOCAL).origin)
    expect(destino.pathname).toBe('/nueva-clave')
    expect(destino.searchParams.get('tienda')).toBe(SLUG)
    // Y nunca el dominio del comercio.
    expect(redirectTo).not.toContain('tienda-e2e.pe')
  })
})

test.describe('dominio propio sin conectar', () => {
  test('sin dominio conectado la tienda se queda en la plataforma', async ({ context, page }) => {
    await simularRpc(context, 'store_public_origin', null)
    await page.goto(`/s/${SLUG}`)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 20_000 })
    // Tiempo de sobra para que la consulta del dominio vuelva y NO redirija.
    await page.waitForTimeout(2_000)
    expect(page.url()).toContain(`${new URL(LOCAL).host}/s/${SLUG}`)
    await expect.poll(() => canonical(page), { timeout: 15_000 }).toContain(`${new URL(LOCAL).host}/s/${SLUG}`)
  })
})
