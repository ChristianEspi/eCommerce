// @vitest-environment node
/**
 * Dominio propio · verificación por DNS y conexión (migración 20261215150000).
 *
 * Lo que se prueba es la FRONTERA: quién puede ver el estado, quién puede
 * pasarlo a `verified` y qué pasa cuando el dominio cambia en medio. La
 * consulta DNS en sí se prueba aparte, sin red (`domain-dns-verify.test.ts`).
 */
import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TENANT_A, TENANT_B, asRole, claimsFor, createTestDatabase, expectFailure } from './harness'

let db: PGlite
let storeA = ''
let storeB = ''

const ownerA = claimsFor(TENANT_A, { companies: [{ id: TENANT_A.companyId, role: 'owner' }] })
const ownerB = claimsFor(TENANT_B, { companies: [{ id: TENANT_B.companyId, role: 'owner' }] })
const viewerA = claimsFor(TENANT_A, {
  sub: '0a000000-0000-4000-8000-0000000000f9',
  email: 'viewer@tenant-a.com',
  companies: [{ id: TENANT_A.companyId, role: 'viewer' }],
})

type Json = Record<string, unknown>

async function as<T = Json>(claims: typeof ownerA, sql: string, params: unknown[] = []): Promise<T> {
  return asRole(db, 'authenticated', claims, async () => (await db.query<{ r: T }>(sql, params)).rows[0]?.r as T)
}
async function asService<T = Json>(sql: string, params: unknown[] = []): Promise<T> {
  return asRole(db, 'service_role', null, async () => (await db.query<{ r: T }>(sql, params)).rows[0]?.r as T)
}
const overview = (claims: typeof ownerA, store: string) =>
  as(claims, `select public.store_domain_overview($1) as r`, [store])
const claim = (claims: typeof ownerA, store: string) =>
  as(claims, `select public.store_domain_claim($1) as r`, [store])
const recordCheck = (store: string, domain: string, token: string, result: string) =>
  asService(`select public.store_domain_record_check($1, $2, $3, $4) as r`, [store, domain, token, result])
const slugFor = async (host: string) =>
  asRole(db, 'anon', null, async () =>
    (await db.query<{ s: string | null }>(`select public.store_slug_for_domain($1) as s`, [host])).rows[0]?.s)

async function entitle(tenant: typeof TENANT_A) {
  await db.query(
    `insert into public.tenant_entitlements (organization_id, company_id, entitlement_code, is_active, source)
     values ($1, $2, 'ecommerce.content.white_label', true, 'hub') on conflict do nothing`,
    [tenant.organizationId, tenant.companyId],
  )
}

beforeAll(async () => {
  db = await createTestDatabase()
  for (const t of [TENANT_A, TENANT_B]) {
    await db.query(`select public.bootstrap_tenant($1, $2, $3, $3, $4, $5, $6, 'Tienda', 'PEN')`, [
      t.organizationId, t.companyId, t.slug, t.adminEmail, t.ownerId, t.storeSlug,
    ])
    await entitle(t)
  }
  storeA = (await db.query<{ id: string }>(`select id from public.stores where slug = $1`, [TENANT_A.storeSlug])).rows[0]!.id
  storeB = (await db.query<{ id: string }>(`select id from public.stores where slug = $1`, [TENANT_B.storeSlug])).rows[0]!.id
  await db.query(`update public.stores set status = 'active', domain = 'tienda-a.pe' where id = $1`, [storeA])
  await db.query(`update public.stores set status = 'active', domain = 'tienda-b.pe' where id = $1`, [storeB])
  await db.query(
    `insert into public.tenant_members (organization_id, company_id, user_id, email, role, status)
     values ($1, $2, $3, 'viewer@tenant-a.com', 'viewer', 'active') on conflict do nothing`,
    [TENANT_A.organizationId, TENANT_A.companyId, viewerA.sub],
  )
}, 180_000)

afterAll(async () => {
  await db?.close()
})

describe('quién ve el estado del dominio', () => {
  it('el owner ve su dominio, sin token hasta que lo pide', async () => {
    const o = await overview(ownerA, storeA)
    expect(o).toMatchObject({
      domain: 'tienda-a.pe',
      entitled: true,
      status: 'none',
      token: null,
      verification_host: '_ebim-verify.tienda-a.pe',
      dns_records: [],
      connected_at: null,
    })
  })

  it('otro tenant no ve la tienda (aislamiento)', async () => {
    expect(await expectFailure(() => overview(ownerB, storeA))).toMatch(/TIENDA_NO_ENCONTRADA|TIENDA_FUERA/)
  })

  it('un viewer de la misma sociedad tampoco', async () => {
    expect(await expectFailure(() => overview(viewerA, storeA))).toMatch(/SIN_PERMISO/)
  })

  it('anon no puede llamar a la consulta', async () => {
    expect(
      await expectFailure(() =>
        asRole(db, 'anon', null, async () => db.query(`select public.store_domain_overview($1)`, [storeA])),
      ),
    ).toMatch(/permission denied/)
  })
})

describe('el paso a verified es solo del servidor', () => {
  let token = ''

  it('pedir el registro deja el estado pendiente con un token de servidor', async () => {
    const c = await claim(ownerA, storeA)
    token = String(c.value)
    expect(token).toMatch(/^[0-9a-f]{32}$/)
    expect(c.host).toBe('_ebim-verify.tienda-a.pe')
    expect(await overview(ownerA, storeA)).toMatchObject({ status: 'pending', token })
  })

  it('el comercio no puede registrar la comprobación ni escribir las columnas nuevas', async () => {
    expect(
      await expectFailure(() =>
        as(ownerA, `select public.store_domain_record_check($1, 'tienda-a.pe', $2, 'ok') as r`, [storeA, token]),
      ),
    ).toMatch(/permission denied/)
    for (const sql of [
      `update public.store_settings set custom_domain_connected_at = now() where store_id = $1`,
      `update public.store_settings set custom_domain_check_result = 'ok' where store_id = $1`,
      `update public.store_settings set custom_domain_dns_records = '[{"type":"CNAME","host":"x","value":"y"}]' where store_id = $1`,
    ]) {
      expect(await expectFailure(() => as(ownerA, sql, [storeA]))).toMatch(/permission denied/)
    }
  })

  it('tampoco las funciones de operador', async () => {
    for (const sql of [
      `select ebim.custom_domains_overview()`,
      `select ebim.custom_domain_mark_connected('tienda-a.pe')`,
      `select ebim.custom_domain_set_records('tienda-a.pe', '[]'::jsonb)`,
    ]) {
      expect(await expectFailure(() => as(ownerA, sql))).toMatch(/permission denied/)
    }
  })

  it('un TXT que no está deja el dominio en failed y la vitrina sin abrir', async () => {
    const r = await recordCheck(storeA, 'tienda-a.pe', token, 'txt_missing')
    expect(r).toMatchObject({ status: 'failed', check_result: 'txt_missing', verified_at: null })
    expect(await slugFor('tienda-a.pe')).toBeNull()
  })

  it('un token que no es el vigente se rechaza (dominio o token cambiaron en medio)', async () => {
    expect(
      await expectFailure(() => recordCheck(storeA, 'tienda-a.pe', 'f'.repeat(32), 'ok')),
    ).toMatch(/DOMINIO_VERIFICACION_OBSOLETA/)
    expect(
      await expectFailure(() => recordCheck(storeA, 'otro.pe', token, 'ok')),
    ).toMatch(/DOMINIO_VERIFICACION_OBSOLETA/)
  })

  it('con el TXT correcto pasa a verified, queda auditado y la vitrina abre', async () => {
    const r = await recordCheck(storeA, 'tienda-a.pe', token, 'ok')
    expect(r).toMatchObject({ status: 'verified', check_result: 'ok' })
    expect(await slugFor('tienda-a.pe')).toBe(TENANT_A.storeSlug)
    expect(await slugFor('www.tienda-a.pe')).toBe(TENANT_A.storeSlug)
    const audit = await db.query<{ n: number }>(
      `select count(*)::int as n from public.audit_log where action = 'store.domain_verified' and store_id = $1`,
      [storeA],
    )
    expect(audit.rows[0]?.n).toBe(1)
  })

  it('verificado no se degrada si después el TXT desaparece', async () => {
    const r = await recordCheck(storeA, 'tienda-a.pe', token, 'txt_missing')
    expect(r).toMatchObject({ status: 'verified' })
  })

  it('el dominio de otro tenant sigue sin abrir', async () => {
    expect(await slugFor('tienda-b.pe')).toBeNull()
  })
})

describe('conexión del sitio (operador)', () => {
  it('no se conecta un dominio sin verificar', async () => {
    await claim(ownerB, storeB)
    expect(
      await expectFailure(() => db.query(`select ebim.custom_domain_mark_connected('tienda-b.pe')`)),
    ).toMatch(/DOMINIO_NO_VERIFICADO/)
  })

  it('los registros del hosting se validan y el comercio los ve', async () => {
    expect(
      await expectFailure(() =>
        db.query(`select ebim.custom_domain_set_records('tienda-a.pe', '[{"type":"MX","host":"a","value":"b"}]')`),
      ),
    ).toMatch(/DOMINIO_REGISTROS_INVALIDOS/)
    await db.query(
      `select ebim.custom_domain_set_records('tienda-a.pe', $1::jsonb)`,
      [JSON.stringify([{ type: 'CNAME', host: 'www.tienda-a.pe', value: 'd111.cloudfront.net', purpose: 'site' }])],
    )
    const o = await overview(ownerA, storeA)
    expect(o.dns_records).toEqual([
      { type: 'CNAME', host: 'www.tienda-a.pe', value: 'd111.cloudfront.net', purpose: 'site' },
    ])
  })

  it('conectar deja la fecha; la cola del operador lo lista primero mientras falta', async () => {
    const before = await db.query<{ domain: string }>(`select domain from ebim.custom_domains_overview()`)
    expect(before.rows[0]?.domain).toBe('tienda-a.pe')
    await db.query(`select ebim.custom_domain_mark_connected('tienda-a.pe')`)
    expect((await overview(ownerA, storeA)).connected_at).not.toBeNull()
  })

  it('cambiar el dominio reinicia todo: estado, registros y conexión', async () => {
    await as(ownerA, `select public.update_store($1, p_domain => 'nueva-a.pe') as r`, [storeA])
    expect(await overview(ownerA, storeA)).toMatchObject({
      domain: 'nueva-a.pe',
      status: 'none',
      token: null,
      checked_at: null,
      check_result: null,
      dns_records: [],
      connected_at: null,
    })
    expect(await slugFor('tienda-a.pe')).toBeNull()
  })

  it('un token nuevo borra el resultado de la comprobación anterior', async () => {
    const c1 = await claim(ownerA, storeA)
    await recordCheck(storeA, 'nueva-a.pe', String(c1.value), 'txt_mismatch')
    expect((await overview(ownerA, storeA)).check_result).toBe('txt_mismatch')
    await claim(ownerA, storeA)
    expect(await overview(ownerA, storeA)).toMatchObject({ status: 'pending', check_result: null, checked_at: null })
  })

  it('retirar el addon apaga el dominio sin chocar con las reglas nuevas', async () => {
    const c = await claim(ownerA, storeA)
    await recordCheck(storeA, 'nueva-a.pe', String(c.value), 'ok')
    await db.query(`select ebim.custom_domain_mark_connected('nueva-a.pe')`)
    await db.query(
      `update public.tenant_entitlements set is_active = false
        where organization_id = $1 and company_id = $2 and entitlement_code = 'ecommerce.content.white_label'`,
      [TENANT_A.organizationId, TENANT_A.companyId],
    )
    const row = await db.query<{ status: string; connected: string | null }>(
      `select custom_domain_status as status, custom_domain_connected_at as connected
         from public.store_settings where store_id = $1`,
      [storeA],
    )
    expect(row.rows[0]).toEqual({ status: 'none', connected: null })
    expect(await slugFor('nueva-a.pe')).toBeNull()
  })
})
