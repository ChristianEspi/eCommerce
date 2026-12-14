// @vitest-environment node
/**
 * Presentaciones de producto para `order-intake` y `shopping-chat`, contra
 * Postgres REAL. Sustituye la lectura directa de `product_variants` con
 * `service_role`.
 *
 * Lo que no puede fallar:
 *
 *  · **solo la tienda del slug**: un producto de otra sociedad no devuelve nada;
 *  · **solo lo publicado**: borrador y publicación futura no devuelven nada;
 *  · **solo variantes activas**, ordenadas, y como mucho 20 por producto;
 *  · **ni precio ni existencia** en la respuesta;
 *  · **sin sesión no hay puerta**: el SKU no es público.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { TENANT_A, TENANT_B, asRole, createTestDatabase, expectFailure } from './harness.ts'

type Row = Record<string, unknown>

const COMPRADOR = '0e100000-0000-4000-8000-00000000f001'

let db: PGlite
let storeA = ''
let storeB = ''
let camiseta = ''
let muchas = ''
let borrador = ''
let futuro = ''
let ajeno = ''

async function svc<T = Row>(query: string, params: unknown[] = []): Promise<T[]> {
  return asRole(db, 'service_role', null, async () => (await db.query<T>(query, params)).rows)
}

async function id(query: string, params: unknown[]): Promise<string> {
  const [row] = await svc<{ id: string }>(query, params)
  return String(row?.id)
}

function shopper(sub: string) {
  return { sub, email: `${sub}@compras.test`, org_id: '', companies: [], active_company: '' }
}

async function presentaciones(ids: string[], slug = TENANT_A.storeSlug): Promise<Row[]> {
  return asRole(db, 'authenticated', shopper(COMPRADOR), async () =>
    (
      await db.query<Row>(`select * from public.product_presentations_for_slug($1, $2::uuid[])`, [slug, ids])
    ).rows,
  )
}

async function producto(
  tenant: typeof TENANT_A,
  store: string,
  sku: string,
  options: { status?: string; publishedAt?: string | null } = {},
): Promise<string> {
  const { status = 'published', publishedAt = 'now' } = options
  return id(
    `insert into public.products
       (organization_id, company_id, store_id, sku, slug, name, price, currency, stock, status, published_at, kind)
     values ($1, $2, $3, $4, lower($4), $4, '10.00', 'PEN', 100, $5::public.product_status,
             case when $6::text is null then null
                  when $6::text = 'now' then now()
                  else $6::timestamptz end,
             'variant'::public.product_kind)
     returning id`,
    [tenant.organizationId, tenant.companyId, store, sku, status, publishedAt],
  )
}

async function variante(
  tenant: typeof TENANT_A,
  store: string,
  productId: string,
  sku: string,
  options: { active?: boolean; position?: number } = {},
): Promise<string> {
  const { active = true, position = 0 } = options
  return id(
    `insert into public.product_variants
       (organization_id, company_id, store_id, product_id, sku, name, price, stock, is_active, is_default, position)
     values ($1, $2, $3, $4, $5, $5, '9.00', 10, $6, false, $7) returning id`,
    [tenant.organizationId, tenant.companyId, store, productId, sku, active, position],
  )
}

beforeAll(async () => {
  db = await createTestDatabase()
  for (const tenant of [TENANT_A, TENANT_B]) {
    await svc(`select public.bootstrap_tenant($1, $2, $3, $3, $4, $5, $6, 'Tienda', 'PEN')`, [
      tenant.organizationId,
      tenant.companyId,
      tenant.slug,
      tenant.adminEmail,
      tenant.ownerId,
      tenant.storeSlug,
    ])
  }
  await svc(`update public.stores set status = 'active'`)
  storeA = await id(`select id from public.stores where slug = $1`, [TENANT_A.storeSlug])
  storeB = await id(`select id from public.stores where slug = $1`, [TENANT_B.storeSlug])

  camiseta = await producto(TENANT_A, storeA, 'PP-CAMISETA')
  await variante(TENANT_A, storeA, camiseta, 'PP-CAM-VERDE', { position: 2 })
  await variante(TENANT_A, storeA, camiseta, 'PP-CAM-ROJA', { position: 1 })
  await variante(TENANT_A, storeA, camiseta, 'PP-CAM-AZUL', { active: false, position: 0 })

  muchas = await producto(TENANT_A, storeA, 'PP-MUCHAS')
  for (let i = 0; i < 25; i++) {
    await variante(TENANT_A, storeA, muchas, `PP-M-${String(i).padStart(2, '0')}`, { position: i })
  }

  borrador = await producto(TENANT_A, storeA, 'PP-BORRADOR', { status: 'draft', publishedAt: null })
  await variante(TENANT_A, storeA, borrador, 'PP-BOR-1')
  futuro = await producto(TENANT_A, storeA, 'PP-FUTURO', { publishedAt: '2099-01-01T00:00:00Z' })
  await variante(TENANT_A, storeA, futuro, 'PP-FUT-1')

  ajeno = await producto(TENANT_B, storeB, 'PP-AJENO')
  await variante(TENANT_B, storeB, ajeno, 'PP-AJE-1')
}, 240_000)

afterAll(async () => {
  await db?.close()
})

describe('presentaciones de la tienda del slug', () => {
  it('devuelve las variantes activas en orden, sin precio ni existencia', async () => {
    const filas = await presentaciones([camiseta])
    expect(filas.map((f) => f.sku)).toEqual(['PP-CAM-ROJA', 'PP-CAM-VERDE'])
    expect(Object.keys(filas[0] ?? {}).sort()).toEqual(['id', 'name', 'position', 'product_id', 'sku'])
    expect(filas.every((f) => f.product_id === camiseta)).toBe(true)
  })

  it('corta en 20 presentaciones por producto', async () => {
    const filas = await presentaciones([muchas, camiseta])
    expect(filas.filter((f) => f.product_id === muchas)).toHaveLength(20)
    expect(filas.filter((f) => f.product_id === camiseta)).toHaveLength(2)
  })

  it('un borrador o una publicación futura no devuelven nada', async () => {
    expect(await presentaciones([borrador, futuro])).toEqual([])
  })

  it('un producto de otra sociedad no se ve desde esta tienda', async () => {
    expect(await presentaciones([ajeno])).toEqual([])
    expect((await presentaciones([ajeno], TENANT_B.storeSlug)).map((f) => f.sku)).toEqual(['PP-AJE-1'])
    expect(await presentaciones([camiseta], TENANT_B.storeSlug)).toEqual([])
  })

  it('una lista vacía no devuelve nada y más de 100 ids se rechaza', async () => {
    expect(await presentaciones([])).toEqual([])
    const ids = Array.from({ length: 101 }, () => camiseta)
    expect(await expectFailure(() => presentaciones(ids))).toMatch(/PRODUCTOS_EXCESIVOS/)
  })
})

describe('la puerta', () => {
  it('`anon` no la ejecuta', async () => {
    const message = await expectFailure(() =>
      asRole(db, 'anon', null, async () =>
        (await db.query(`select * from public.product_presentations_for_slug('tienda-a', '{}'::uuid[])`)).rows,
      ),
    )
    expect(message).toMatch(/permission denied/i)
  })

  it('`authenticated` sin `sub` en el JWT no pasa', async () => {
    const message = await expectFailure(() =>
      asRole(db, 'authenticated', null, async () =>
        (await db.query(`select * from public.product_presentations_for_slug($1, '{}'::uuid[])`, [TENANT_A.storeSlug])).rows,
      ),
    )
    expect(message).toMatch(/NO_AUTENTICADO/)
  })

  it('una tienda inexistente no responde', async () => {
    expect(await expectFailure(() => presentaciones([camiseta], 'no-existe'))).toMatch(/TIENDA_NO_DISPONIBLE/)
  })
})
