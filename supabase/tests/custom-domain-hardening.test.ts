// @vitest-environment node
/**
 * Dominio propio · lo que faltaba (migración `20261215180000_custom_domain_hardening.sql`).
 *
 *  1. Lista negra: nadie declara un dominio de la plataforma.
 *  2. Reservas ajenas: un dominio verificado no se toma; uno pendiente reciente
 *     tampoco; uno pendiente de más de 7 días se libera y queda en bitácora.
 *  3. Turno atómico para las comprobaciones DNS.
 *  4. CORS / correos / sitemap: solo con el dominio verificado Y conectado y la
 *     tienda activa.
 *  5. Re-verificación: aviso, desactivación a los 7 días y aviso de vuelta.
 */
import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { TENANT_A, TENANT_B, asRole, createTestDatabase, expectFailure } from './harness'

type Row = Record<string, unknown>
let db: PGlite
let storeA = ''
let storeB = ''

const q = async (sql: string, params: unknown[] = []) => (await db.query<Row>(sql, params)).rows
const svc = (sql: string, params: unknown[] = []) => asRole(db, 'service_role', null, () => q(sql, params))
const anon = (sql: string, params: unknown[] = []) => asRole(db, 'anon', null, () => q(sql, params))

/** Deja la tienda con dominio verificado (y conectado, si se pide), como lo haría el servidor. */
async function live(store: string, domain: string, connected = true) {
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
  await q(`update public.stores set status = 'active' where id in ($1, $2)`, [storeA, storeB])
}, 180_000)

afterAll(async () => {
  await db?.close()
})

beforeEach(async () => {
  await q(`update public.stores set domain = null where id in ($1, $2)`, [storeA, storeB])
})

describe('lista negra (DOM-03)', () => {
  it.each(['tienda.ebim.pe', 'ebim.pe', 'qas.d1bk7wlkgx9eqm.amplifyapp.com', 'x.supabase.co', 'abc.cloudfront.net'])(
    '%s no se puede declarar',
    async (domain) => {
      expect(await expectFailure(() => q(`update public.stores set domain = $2 where id = $1`, [storeA, domain]))).toMatch(
        /TIENDA_DOMINIO_RESERVADO/,
      )
    },
  )

  it('un dominio normal sí, y se guarda en minúsculas con su fecha', async () => {
    await q(`update public.stores set domain = 'Tienda-A.PE' where id = $1`, [storeA])
    const [row] = await q(`select domain, domain_set_at is not null as fecha from public.stores where id = $1`, [storeA])
    expect(row).toEqual({ domain: 'tienda-a.pe', fecha: true })
  })
})

describe('reservas ajenas (revisión QA-01)', () => {
  it('un dominio que otro ya verificó no se puede tomar', async () => {
    await live(storeB, 'marca-b.pe')
    expect(await expectFailure(() => q(`update public.stores set domain = 'marca-b.pe' where id = $1`, [storeA]))).toMatch(
      /TIENDA_DOMINIO_DUPLICADO: otro comercio ya verificó/,
    )
  })

  it('uno pendiente y reciente tampoco: dice cuándo quedará libre', async () => {
    await q(`update public.stores set domain = 'marca-b.pe' where id = $1`, [storeB])
    expect(await expectFailure(() => q(`update public.stores set domain = 'marca-b.pe' where id = $1`, [storeA]))).toMatch(
      /TIENDA_DOMINIO_DUPLICADO: .*quedará libre el \d{2}\/\d{2}\/\d{4}/,
    )
  })

  it('uno pendiente de más de 7 días se libera, la otra tienda se reinicia y queda en la bitácora de ambas', async () => {
    await q(`update public.stores set domain = 'marca-b.pe' where id = $1`, [storeB])
    await q(`update public.stores set domain_set_at = now() - interval '8 days' where id = $1`, [storeB])
    await q(`update public.stores set domain = 'marca-b.pe' where id = $1`, [storeA])

    const rows = await q(`select id, domain from public.stores where id in ($1, $2) order by domain nulls first`, [storeA, storeB])
    expect(rows).toEqual([
      { id: storeB, domain: null },
      { id: storeA, domain: 'marca-b.pe' },
    ])
    const audit = await svc(
      `select organization_id, action from public.audit_log where action in ('store.domain_released', 'store.domain_claimed_released')
        order by action`,
    )
    expect(audit).toEqual([
      { organization_id: TENANT_A.organizationId, action: 'store.domain_claimed_released' },
      { organization_id: TENANT_B.organizationId, action: 'store.domain_released' },
    ])
  })
})

describe('turno atómico de comprobación (revisión QA-01)', () => {
  it('da turno una vez; el segundo dentro del intervalo no; vencido, otra vez', async () => {
    const take = async () =>
      (await svc(`select public.store_domain_take_check_slot($1, 10) as ok`, [storeA]))[0]?.ok
    await q(`update public.store_settings set custom_domain_last_attempt_at = null where store_id = $1`, [storeA])
    expect(await take()).toBe(true)
    expect(await take()).toBe(false)
    await q(`update public.store_settings set custom_domain_last_attempt_at = now() - interval '11 seconds' where store_id = $1`, [storeA])
    expect(await take()).toBe(true)
  })

  it('solo lo usa el servidor', async () => {
    expect(await expectFailure(() => anon(`select public.store_domain_take_check_slot($1)`, [storeA]))).toMatch(/permission denied/)
  })
})

describe('orígenes del dominio propio (DOM-06 / DOM-08)', () => {
  const allowed = async (origin: string) => (await anon(`select public.store_origin_allowed($1) as ok`, [origin]))[0]?.ok
  const publicOrigin = async (slug: string) => (await anon(`select public.store_public_origin($1) as o`, [slug]))[0]?.o

  it('verificado y conectado: vale para CORS, el sitemap y los correos', async () => {
    await live(storeA, 'tienda-a.pe')
    expect(await allowed('https://tienda-a.pe')).toBe(true)
    expect(await allowed('https://www.tienda-a.pe')).toBe(true)
    expect(await publicOrigin(TENANT_A.storeSlug)).toBe('https://tienda-a.pe')
    // Interna (la llaman las funciones de la base, como dueño): se prueba igual.
    const [p] = await q(`select ebim.notification_store_params($1) as p`, [storeA])
    expect((p?.p as Row).store_domain).toBe('tienda-a.pe')
  })

  it('verificado pero sin conectar, http o un origen ajeno: no vale', async () => {
    await live(storeA, 'tienda-a.pe', false)
    expect(await allowed('https://tienda-a.pe')).toBe(false)
    expect(await publicOrigin(TENANT_A.storeSlug)).toBe(null)
    await live(storeA, 'tienda-a.pe', true)
    expect(await allowed('http://tienda-a.pe')).toBe(false)
    expect(await allowed('https://otra.pe')).toBe(false)
    expect(await allowed('https://tienda-a.pe.evil.com')).toBe(false)
  })

  it('tienda suspendida: deja de valer', async () => {
    await live(storeA, 'tienda-a.pe')
    await q(`update public.stores set status = 'suspended' where id = $1`, [storeA])
    expect(await allowed('https://tienda-a.pe')).toBe(false)
    await q(`update public.stores set status = 'active' where id = $1`, [storeA])
  })
})

describe('re-verificación periódica (DOM-09)', () => {
  const recheck = async (ok: boolean) =>
    (await svc(`select public.custom_domain_record_recheck($1, $2) as r`, [storeA, ok]))[0]?.r

  it('avisa al perderse, espera 7 días, desactiva y deja de servir; al volver avisa', async () => {
    await live(storeA, 'tienda-a.pe')
    await svc(`delete from public.notification_emails where kind like 'store.domain_%'`)
    expect((await svc(`select count(*)::int as n from public.custom_domains_to_recheck()`))[0]?.n).toBe(1)

    expect(await recheck(false)).toBe('lost')
    expect(await recheck(false)).toBe('still_lost')
    expect(await recheck(true)).toBe('restored')
    expect(await recheck(true)).toBe('ok')

    expect(await recheck(false)).toBe('lost')
    await q(`update public.store_settings set custom_domain_lost_at = now() - interval '8 days' where store_id = $1`, [storeA])
    expect(await recheck(false)).toBe('disabled')

    const [ss] = await q(`select custom_domain_status, custom_domain_connected_at from public.store_settings where store_id = $1`, [storeA])
    expect(ss).toEqual({ custom_domain_status: 'failed', custom_domain_connected_at: null })
    expect((await anon(`select public.store_origin_allowed('https://tienda-a.pe') as ok`))[0]?.ok).toBe(false)

    const kinds = await svc(`select kind from public.notification_emails where kind like 'store.domain_%' order by created_at`)
    expect(kinds.map((k) => k.kind)).toEqual(['store.domain_lost', 'store.domain_restored', 'store.domain_disabled'])
  })

  it('solo lo usa el servidor', async () => {
    expect(await expectFailure(() => anon(`select * from public.custom_domains_to_recheck()`))).toMatch(/permission denied/)
  })
})

describe('subdominios de prueba de la plataforma (solo QAS/DEV, 20261215200000)', () => {
  const setDomain = (domain: string) => q(`update public.stores set domain = $2 where id = $1`, [storeA, domain])
  const configurar = (value: unknown) =>
    q(
      `insert into ebim.platform_config (key, value) values ('test_domain_suffixes', $1::jsonb)
       on conflict (key) do update set value = excluded.value`,
      [JSON.stringify(value)],
    )

  it('sin configuración (producción) ebim.pe sigue bloqueado', async () => {
    await q(`delete from ebim.platform_config`)
    expect(await expectFailure(() => setDomain('tienda1-test.ebim.pe'))).toMatch(/TIENDA_DOMINIO_RESERVADO/)
  })

  it('con test_domain_suffixes = ["ebim.pe"] se permiten sus subdominios, no el dominio mismo', async () => {
    await configurar(['ebim.pe'])
    await setDomain('tienda1-test.ebim.pe')
    expect((await q(`select domain from public.stores where id = $1`, [storeA]))[0]?.domain).toBe('tienda1-test.ebim.pe')
    expect(await expectFailure(() => setDomain('ebim.pe'))).toMatch(/TIENDA_DOMINIO_RESERVADO/)
    await q(`delete from ebim.platform_config`)
  })

  it('el hosting sigue bloqueado aunque alguien lo configure', async () => {
    await configurar(['amplifyapp.com', 'supabase.co'])
    expect(await expectFailure(() => setDomain('x.amplifyapp.com'))).toMatch(/TIENDA_DOMINIO_RESERVADO/)
    expect(await expectFailure(() => setDomain('y.supabase.co'))).toMatch(/TIENDA_DOMINIO_RESERVADO/)
    await q(`delete from ebim.platform_config`)
  })

  it('la configuración no la toca nadie más que el servidor', async () => {
    expect(await expectFailure(() => anon(`select * from ebim.platform_config`))).toMatch(/permission denied/)
  })
})
