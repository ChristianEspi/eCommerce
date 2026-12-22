// @vitest-environment node
/**
 * DOM-07 · `store_return_origin_for_me` (migración `20261222100000`).
 *
 * Después de fijar la contraseña en la plataforma, ¿se ofrece «Volver a la
 * tienda» en su dominio propio? Solo si el dominio está verificado y conectado
 * Y la cuenta ya es cliente de esa tienda, probado con filas que solo escribe la
 * propia persona. El vínculo B2B que da de alta el comercio NO basta.
 */
import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { TENANT_A, TENANT_B, asRole, createTestDatabase, expectFailure } from './harness'

type Row = Record<string, unknown>
let db: PGlite
let storeA = ''
let storeB = ''
let channelA = ''

const COMPRADOR = '0f300000-0000-4000-8000-00000000d001'
const AJENO = '0f300000-0000-4000-8000-00000000d002'

const q = async (sql: string, params: unknown[] = []) => (await db.query<Row>(sql, params)).rows
const svc = (sql: string, params: unknown[] = []) => asRole(db, 'service_role', null, () => q(sql, params))
const como = (user: string, sql: string, params: unknown[] = []) =>
  asRole(db, 'authenticated', { sub: user, email: `${user}@x.test`, org_id: '', companies: [], active_company: '' }, () =>
    q(sql, params),
  )
const vuelta = async (user: string, slug: string) =>
  (await como(user, `select public.store_return_origin_for_me($1) as o`, [slug]))[0]?.o ?? null

async function conectar(store: string, domain: string, connected = true) {
  await q(`update public.stores set domain = $2 where id = $1`, [store, domain])
  await q(
    `update public.store_settings set custom_domain_status = 'verified', custom_domain_verified_at = now(),
            custom_domain_token = md5('tok'), custom_domain_dns_records = '[{"type":"CNAME","host":"x","value":"y"}]',
            custom_domain_connected_at = case when $2 then now() else null end
      where store_id = $1`,
    [store, connected],
  )
}

beforeAll(async () => {
  db = await createTestDatabase()
  for (const t of [TENANT_A, TENANT_B]) {
    await q(`select public.bootstrap_tenant($1, $2, $3, $3, $4, $5, $6, 'Tienda', 'PEN')`, [
      t.organizationId, t.companyId, t.slug, t.adminEmail, t.ownerId, t.storeSlug,
    ])
  }
  storeA = String((await q(`select id from public.stores where slug = $1`, [TENANT_A.storeSlug]))[0]?.id)
  storeB = String((await q(`select id from public.stores where slug = $1`, [TENANT_B.storeSlug]))[0]?.id)
  channelA = String((await q(`select id from public.channels where store_id = $1 limit 1`, [storeA]))[0]?.id)
  await q(`update public.stores set status = 'active' where id in ($1, $2)`, [storeA, storeB])
  for (const id of [COMPRADOR, AJENO]) {
    await q(`insert into auth.users (id, email) values ($1, $2)`, [id, `${id}@x.test`])
  }
}, 180_000)

afterAll(async () => {
  await db?.close()
})

beforeEach(async () => {
  await svc(`delete from public.carts where user_id in ($1, $2)`, [COMPRADOR, AJENO])
  await svc(`delete from public.consumer_addresses where user_id in ($1, $2)`, [COMPRADOR, AJENO])
  await svc(`delete from public.buyer_account_selections where user_id in ($1, $2)`, [COMPRADOR, AJENO])
  await svc(`delete from public.business_account_users where user_id in ($1, $2)`, [COMPRADOR, AJENO])
  await q(`update public.stores set domain = null where id in ($1, $2)`, [storeA, storeB])
  await conectar(storeA, 'tienda-a.pe')
})

async function carrito(user: string, store = storeA, channel = channelA) {
  const [s] = await q(`select organization_id, company_id from public.stores where id = $1`, [store])
  await svc(
    `insert into public.carts (organization_id, company_id, store_id, channel_id, user_id, currency)
     values ($1, $2, $3, $4, $5, 'PEN')`,
    [s!.organization_id, s!.company_id, store, channel, user],
  )
}

async function cuentaEmpresa(user: string, elegida: boolean) {
  const [c] = await svc(
    `insert into public.customers (organization_id, company_id, kind, code, name, email)
     values ($1, $2, 'company', 'C-' || substr(md5(random()::text), 1, 6), 'Cliente', 'c@cli.pe') returning id`,
    [TENANT_A.organizationId, TENANT_A.companyId],
  )
  const [a] = await svc(
    `insert into public.business_accounts (organization_id, company_id, customer_id, code, name)
     values ($1, $2, $3, 'CTA-' || substr(md5(random()::text), 1, 6), 'Cuenta') returning id`,
    [TENANT_A.organizationId, TENANT_A.companyId, c!.id],
  )
  await svc(
    `insert into public.business_account_users (organization_id, company_id, business_account_id, user_id, email, role, status)
     values ($1, $2, $3, $4, $5, 'buyer', 'active')`,
    [TENANT_A.organizationId, TENANT_A.companyId, a!.id, user, `${user}@x.test`],
  )
  if (elegida) {
    await svc(
      `insert into public.buyer_account_selections (organization_id, company_id, user_id, business_account_id)
       values ($1, $2, $3, $4)`,
      [TENANT_A.organizationId, TENANT_A.companyId, user, a!.id],
    )
  }
}

describe('store_return_origin_for_me (DOM-07)', () => {
  it('sin sesión: error, no un null que se confunda con «no es cliente»', async () => {
    const fallo = await expectFailure(() =>
      asRole(db, 'anon', null, () => q(`select public.store_return_origin_for_me($1)`, [TENANT_A.storeSlug])),
    )
    expect(fallo).toMatch(/permission denied|NO_AUTENTICADO/)
  })

  it('cliente con carrito en la tienda y dominio conectado: https://<dominio>', async () => {
    await carrito(COMPRADOR)
    expect(await vuelta(COMPRADOR, TENANT_A.storeSlug)).toBe('https://tienda-a.pe')
  })

  it('cliente con dirección de consumidor en la tienda: https://<dominio>', async () => {
    await svc(
      `insert into public.consumer_addresses (organization_id, company_id, store_id, user_id, label, address)
       values ($1, $2, $3, $4, 'Casa', 'Av. Siempre Viva 123')`,
      [TENANT_A.organizationId, TENANT_A.companyId, storeA, COMPRADOR],
    )
    expect(await vuelta(COMPRADOR, TENANT_A.storeSlug)).toBe('https://tienda-a.pe')
  })

  it('cliente B2B que ELIGIÓ su cuenta de empresa: https://<dominio>', async () => {
    await cuentaEmpresa(COMPRADOR, true)
    expect(await vuelta(COMPRADOR, TENANT_A.storeSlug)).toBe('https://tienda-a.pe')
  })

  it('vínculo B2B dado de alta por el comercio, aunque esté activo, NO basta', async () => {
    await cuentaEmpresa(COMPRADOR, false)
    expect(await vuelta(COMPRADOR, TENANT_A.storeSlug)).toBeNull()
  })

  it('cuenta sin relación con la tienda: null', async () => {
    await carrito(COMPRADOR)
    expect(await vuelta(AJENO, TENANT_A.storeSlug)).toBeNull()
  })

  it('cliente de OTRA tienda no vuelve al dominio de esta', async () => {
    await conectar(storeB, 'tienda-b.pe')
    await carrito(COMPRADOR)
    expect(await vuelta(COMPRADOR, TENANT_B.storeSlug)).toBeNull()
  })

  it('dominio verificado pero sin conectar: null', async () => {
    await conectar(storeA, 'tienda-a.pe', false)
    await carrito(COMPRADOR)
    expect(await vuelta(COMPRADOR, TENANT_A.storeSlug)).toBeNull()
  })

  it('tienda inactiva o slug inexistente: null', async () => {
    await carrito(COMPRADOR)
    await q(`update public.stores set status = 'draft' where id = $1`, [storeA])
    try {
      expect(await vuelta(COMPRADOR, TENANT_A.storeSlug)).toBeNull()
    } finally {
      await q(`update public.stores set status = 'active' where id = $1`, [storeA])
    }
    expect(await vuelta(COMPRADOR, 'no-existe')).toBeNull()
  })

  it('anon no tiene EXECUTE', async () => {
    const [row] = await q(
      `select has_function_privilege('anon', 'public.store_return_origin_for_me(text)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.store_return_origin_for_me(text)', 'execute') as auth`,
    )
    expect(row).toEqual({ anon: false, auth: true })
  })
})
