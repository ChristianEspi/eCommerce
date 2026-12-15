// @vitest-environment node
/**
 * Dominio propio en el borde (2026-12-15): CORS con el dominio verificado
 * (DOM-06), enlaces de correo al dominio de la tienda (DOM-08) y decisión de la
 * re-verificación diaria (DOM-09). Sin red: las piezas son puras.
 */
import { describe, expect, it } from 'vitest'
import { cachedOriginCheck } from '../functions/_shared/cors.ts'
import { serveJson } from '../functions/_shared/http.ts'
import { decideRecheck } from '../functions/_shared/domains/reverify.ts'
import { actionUrl, storeBase, unsubscribeUrl } from '../functions/_shared/notifications/templates.ts'

const BASE = 'https://qas.ejemplo.app'

describe('CORS con el dominio propio (DOM-06)', () => {
  const handler = (check: (o: string) => Promise<boolean>) =>
    serveJson(
      { allowedOrigins: ['https://qas.ejemplo.app'], isAllowedOrigin: check, service: 'prueba', sinks: [] },
      async () => ({ status: 200, body: { ok: true } }),
    )
  const call = (h: ReturnType<typeof handler>, origin: string, method = 'POST') =>
    h(new Request('https://fn.test/x', { method, headers: { origin, 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : null }))

  it('la lista fija sigue valiendo sin consultar nada', async () => {
    let calls = 0
    const res = await call(handler(async () => { calls += 1; return false }), 'https://qas.ejemplo.app')
    expect(res.headers.get('access-control-allow-origin')).toBe('https://qas.ejemplo.app')
    expect(calls).toBe(0)
  })

  it('un dominio de tienda verificado y conectado recibe Allow-Origin, también en el preflight', async () => {
    const h = handler(async (o) => o === 'https://tienda-a.pe')
    expect((await call(h, 'https://tienda-a.pe')).headers.get('access-control-allow-origin')).toBe('https://tienda-a.pe')
    expect((await call(h, 'https://tienda-a.pe', 'OPTIONS')).headers.get('access-control-allow-origin')).toBe('https://tienda-a.pe')
  })

  it('un origen ajeno sigue sin Allow-Origin', async () => {
    const res = await call(handler(async () => false), 'https://evil.com')
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('la comprobación se cachea: un sí dura más que un no, y un fallo cuenta como no', async () => {
    let now = 0
    let calls = 0
    let answer = true
    const check = cachedOriginCheck(async () => { calls += 1; return answer }, { okMs: 1000, denyMs: 100, now: () => now })
    expect(await check('https://a.pe')).toBe(true)
    answer = false
    expect(await check('https://a.pe')).toBe(true)
    expect(calls).toBe(1)
    now = 1001
    expect(await check('https://a.pe')).toBe(false)
    expect(calls).toBe(2)

    const failing = cachedOriginCheck(async () => { throw new Error('caída') })
    expect(await failing('https://b.pe')).toBe(false)
  })
})

describe('enlaces de correo al dominio de la tienda (DOM-08)', () => {
  const pedido = { store_slug: 'tienda-a', order_number: 'EC-1' }

  it('con dominio propio, los enlaces de la tienda van a él; los del backoffice, no', () => {
    const p = { ...pedido, store_domain: 'tienda-a.pe' }
    expect(actionUrl('order.shipped', p, BASE)).toBe('https://tienda-a.pe/s/tienda-a/account?pedido=EC-1#pedidos')
    expect(actionUrl('cart.recovery', p, BASE)).toBe('https://tienda-a.pe/s/tienda-a/cart')
    expect(actionUrl('member.access_granted', { ...p, path: '/app' }, BASE)).toBe(`${BASE}/app`)
    expect(
      unsubscribeUrl('cart.recovery', { ...p, unsubscribe_token: 'a'.repeat(64) }, BASE),
    ).toBe(`https://tienda-a.pe/s/tienda-a/unsubscribe?token=${'a'.repeat(64)}`)
  })

  it('sin dominio, o con uno inválido o de la plataforma, se queda en la URL de la plataforma', () => {
    expect(storeBase(pedido, BASE)).toBe(BASE)
    for (const store_domain of ['x.amplifyapp.com', 'y.cloudfront.net', 'javascript:alert(1)', 'evil.com/x', 'a b.pe']) {
      expect(storeBase({ ...pedido, store_domain }, BASE)).toBe(BASE)
    }
  })

  it('un subdominio de prueba de la plataforma que la base aprobó (solo QAS/DEV) sí se usa', () => {
    expect(storeBase({ ...pedido, store_domain: 'tienda1-test.ebim.pe' }, BASE)).toBe('https://tienda1-test.ebim.pe')
  })
})

describe('re-verificación diaria (DOM-09)', () => {
  const r = (status: 'ok' | 'missing' | 'different' | 'unknown') => ({ type: 'CNAME', host: 'h', value: 'v', status })

  it('todo publicado → ok; algo falta o apunta a otro sitio → lost', () => {
    expect(decideRecheck([r('ok'), r('ok')])).toBe('ok')
    expect(decideRecheck([r('ok'), r('missing')])).toBe('lost')
    expect(decideRecheck([r('different')])).toBe('lost')
  })

  it('si el DNS público no respondió, no se castiga al comercio', () => {
    expect(decideRecheck([r('ok'), r('unknown')])).toBe('unknown')
    expect(decideRecheck([])).toBe('unknown')
  })
})
