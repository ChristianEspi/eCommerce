// @vitest-environment node
/**
 * MFA con app autenticadora, fase 1: la base exige AAL2 (migración
 * `20261215100000_mfa_aal2.sql`, estándar EBIM del 02-dic-2026).
 *
 *  1. **Sin obligación y sin factor, nada cambia.** Es el estado de todo tenant
 *     al aplicar la migración: la lista nace vacía.
 *  2. **El factor voluntario protege.** Con un factor verificado, una sesión
 *     AAL1 se queda sin datos, sin RPC de membresía y sin Storage; AAL2 entra.
 *  3. **La obligación es por rol y por sociedad**, y no toca a los demás roles
 *     ni a la otra sociedad.
 *  4. **El aislamiento sigue en pie** en AAL2.
 *  5. **El front puede decidir en AAL1** (`my_mfa_status`) y **la política solo
 *     la cambia owner/admin**, sin autobloqueo y con auditoría.
 *  6. **El Super Admin** sigue la regla del factor voluntario.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { TENANT_A, TENANT_B, asRole, claimsFor, createTestDatabase, expectFailure } from './harness.ts'

type Row = Record<string, unknown>
type Claims = ReturnType<typeof claimsFor>

let db: PGlite
let storeA = ''

/** Miembro `viewer` de A, para ver que la obligación de un rol no toca a otro. */
const VIEWER_ID = '0a000000-0000-4000-8000-0000000000f1'
const VIEWER_EMAIL = 'visor@tenant-a.com'
const SUPER_ADMIN_ID = '0a000000-0000-4000-8000-0000000000f9'

async function sql(query: string, params: unknown[] = []): Promise<Row[]> {
  return (await db.query<Row>(query, params)).rows
}
async function svc(query: string, params: unknown[] = []): Promise<Row[]> {
  return asRole(db, 'service_role', null, () => sql(query, params))
}
async function as(claims: Claims, query: string, params: unknown[] = []): Promise<Row[]> {
  return asRole(db, 'authenticated', claims, () => sql(query, params))
}

const owner = (aal: 'aal1' | 'aal2' = 'aal1', tenant = TENANT_A) => claimsFor(tenant, { aal } as Partial<Claims>)
const viewer = (aal: 'aal1' | 'aal2' = 'aal1') =>
  claimsFor(TENANT_A, { sub: VIEWER_ID, email: VIEWER_EMAIL, aal } as Partial<Claims>)

async function productsSeen(claims: Claims): Promise<number> {
  const rows = await as(claims, `select count(*)::int as n from public.products`)
  return Number(rows[0]?.n)
}
async function canAccess(claims: Claims): Promise<boolean> {
  const rows = await as(claims, `select ebim.can_access($1, $2) as ok`, [TENANT_A.organizationId, TENANT_A.companyId])
  return rows[0]?.ok === true
}
async function canWriteImage(claims: Claims): Promise<boolean> {
  const rows = await as(claims, `select ebim.can_write_store_object($1) as ok`, [
    `${TENANT_A.organizationId}/${storeA}/producto.png`,
  ])
  return rows[0]?.ok === true
}
async function status(claims: Claims): Promise<Row> {
  const rows = await as(claims, `select public.my_mfa_status() as s`)
  return rows[0]?.s as Row
}

async function addFactor(userId: string, factorStatus: 'verified' | 'unverified' = 'verified'): Promise<void> {
  // Como dueño de la base: en Supabase ni service_role escribe en auth.*.
  await sql(`insert into auth.mfa_factors (user_id, status) values ($1, $2)`, [userId, factorStatus])
}
async function clearFactors(): Promise<void> {
  await sql(`delete from auth.mfa_factors`)
}
async function requireRoles(roles: string[], tenant = TENANT_A): Promise<void> {
  await svc(
    `insert into public.mfa_settings (organization_id, company_id, required_roles)
     values ($1, $2, $3::public.app_role[])
     on conflict (company_id, organization_id) do update set required_roles = excluded.required_roles`,
    [tenant.organizationId, tenant.companyId, `{${roles.join(',')}}`],
  )
}

beforeAll(async () => {
  db = await createTestDatabase()
  for (const tenant of [TENANT_A, TENANT_B]) {
    await svc(`select public.bootstrap_tenant($1, $2, $3, $4, $5, $6, $7, 'Tienda', 'PEN')`, [
      tenant.organizationId, tenant.companyId, tenant.slug, tenant.slug,
      tenant.adminEmail, tenant.ownerId, tenant.storeSlug,
    ])
  }
  const stores = await svc(`select id, organization_id from public.stores`)
  for (const tenant of [TENANT_A, TENANT_B]) {
    const store = String(stores.find((s) => s.organization_id === tenant.organizationId)?.id)
    if (tenant === TENANT_A) storeA = store
    await svc(
      `insert into public.products
         (organization_id, company_id, store_id, sku, slug, name, price, currency, stock, status)
       values ($1, $2, $3, $4, $5, $4, '10.00', 'PEN', 1, 'draft')`,
      [tenant.organizationId, tenant.companyId, store, `SKU-${tenant.slug}`, `producto-${tenant.slug}`],
    )
  }
  await svc(
    `insert into public.tenant_members (organization_id, company_id, user_id, email, role)
     values ($1, $2, $3, $4, 'viewer')`,
    [TENANT_A.organizationId, TENANT_A.companyId, VIEWER_ID, VIEWER_EMAIL],
  )
}, 180_000)

afterAll(async () => {
  await db?.close()
})

describe('sin obligación y sin factor', () => {
  it('nada cambia: AAL1 sigue viendo sus datos, sus RPC y su Storage', async () => {
    await clearFactors()
    await requireRoles([])
    expect(await productsSeen(owner())).toBe(1)
    expect(await canAccess(owner())).toBe(true)
    expect(await canWriteImage(owner())).toBe(true)
    expect(await status(owner())).toMatchObject({ aal: 'aal1', required: false, satisfied: true, role: 'owner' })
  })

  it('un token sin claim aal cuenta como aal1, no como aal2', async () => {
    await clearFactors()
    await addFactor(TENANT_A.ownerId)
    expect(await productsSeen(claimsFor(TENANT_A))).toBe(0)
    await clearFactors()
  })
})

describe('factor voluntario verificado', () => {
  it('AAL1 se queda sin datos, sin can_access y sin Storage; AAL2 entra', async () => {
    await clearFactors()
    await requireRoles([])
    await addFactor(TENANT_A.ownerId)

    expect(await productsSeen(owner('aal1'))).toBe(0)
    expect(await canAccess(owner('aal1'))).toBe(false)
    expect(await canWriteImage(owner('aal1'))).toBe(false)
    const companies = await as(owner('aal1'), `select ebim.member_companies()::text[] as c`)
    expect(companies[0]?.c).toEqual([])

    expect(await productsSeen(owner('aal2'))).toBe(1)
    expect(await canAccess(owner('aal2'))).toBe(true)
    expect(await canWriteImage(owner('aal2'))).toBe(true)
  })

  it('un factor sin verificar (alta a medias) no exige nada', async () => {
    await clearFactors()
    await addFactor(TENANT_A.ownerId, 'unverified')
    expect(await productsSeen(owner('aal1'))).toBe(1)
  })

  it('el factor de un usuario no afecta a otro miembro de la misma sociedad', async () => {
    await clearFactors()
    await addFactor(TENANT_A.ownerId)
    expect(await canAccess(viewer('aal1'))).toBe(true)
  })
})

describe('obligación por rol y por sociedad', () => {
  it('obliga al rol listado y deja pasar a los demás', async () => {
    await clearFactors()
    await requireRoles(['owner'])

    expect(await productsSeen(owner('aal1'))).toBe(0)
    expect(await canAccess(owner('aal1'))).toBe(false)
    expect(await productsSeen(owner('aal2'))).toBe(1)

    expect(await canAccess(viewer('aal1'))).toBe(true)
  })

  it('la obligación de una sociedad no alcanza a la otra', async () => {
    await clearFactors()
    await requireRoles(['owner'], TENANT_A)
    await requireRoles([], TENANT_B)
    expect(await productsSeen(owner('aal1', TENANT_B))).toBe(1)
  })

  it('my_mfa_status responde en AAL1, que es cuando el front lo necesita', async () => {
    await clearFactors()
    await requireRoles(['owner'])
    expect(await status(owner('aal1'))).toEqual({
      aal: 'aal1',
      has_factor: false,
      role: 'owner',
      role_required: true,
      grace_until: null,
      required: true,
      satisfied: false,
    })
    expect(await status(owner('aal2'))).toMatchObject({ required: true, satisfied: true })
    expect(await status(viewer('aal1'))).toMatchObject({ role: 'viewer', required: false, satisfied: true })
  })
})

describe('aislamiento en AAL2', () => {
  it('AAL2 no abre la otra organización ni su política', async () => {
    await clearFactors()
    await requireRoles(['owner'], TENANT_A)
    await requireRoles(['owner', 'admin'], TENANT_B)
    const products = await as(owner('aal2'), `select organization_id from public.products`)
    expect(products.every((r) => r.organization_id === TENANT_A.organizationId)).toBe(true)
    const settings = await as(owner('aal2'), `select organization_id from public.mfa_settings`)
    expect(settings.map((r) => r.organization_id)).toEqual([TENANT_A.organizationId])
  })

  it('authenticated no lee auth.mfa_factors ni escribe mfa_settings directamente', async () => {
    expect(await expectFailure(() => as(owner('aal2'), `select count(*) from auth.mfa_factors`))).toMatch(/permission denied/)
    expect(
      await expectFailure(() => as(owner('aal2'), `update public.mfa_settings set required_roles = '{}'`)),
    ).toMatch(/permission denied/)
  })
})

describe('mfa_settings_set', () => {
  it('solo owner/admin cambian la política', async () => {
    await clearFactors()
    await requireRoles([])
    expect(await expectFailure(() => as(viewer('aal1'), `select public.mfa_settings_set('{viewer}')`))).toMatch(/MFA_NO_AUTORIZADO/)
  })

  it('nadie se obliga a sí mismo sin estar en AAL2', async () => {
    await clearFactors()
    await requireRoles([])
    expect(await expectFailure(() => as(owner('aal1'), `select public.mfa_settings_set('{owner}')`))).toMatch(/MFA_ACTIVA_TU_FACTOR/)
  })

  it('obligar a otros roles en AAL1 funciona, se ordena, deduplica y se audita', async () => {
    await clearFactors()
    await requireRoles([])
    const res = await as(owner('aal1'), `select public.mfa_settings_set('{viewer,catalog,viewer}') as r`)
    expect(res[0]?.r).toMatchObject({ required_roles: ['catalog', 'viewer'], pending: {}, grace_days: 0 })
    const audit = await svc(
      `select action, changes from public.audit_log
        where organization_id = $1 and action = 'mfa.policy_updated' order by occurred_at desc limit 1`,
      [TENANT_A.organizationId],
    )
    expect(audit[0]?.changes).toMatchObject({ required_roles: { from: [], to: ['catalog', 'viewer'] } })
    expect(await canAccess(viewer('aal1'))).toBe(false)
  })

  it('en AAL2 el owner sí puede obligar a su propio rol', async () => {
    await clearFactors()
    await requireRoles([])
    const res = await as(owner('aal2'), `select public.mfa_settings_set('{owner,admin}') as r`)
    expect(res[0]?.r).toMatchObject({ required_roles: ['owner', 'admin'] })
    expect(await canAccess(owner('aal1'))).toBe(false)
  })

  it('anon no puede llamarla', async () => {
    expect(
      await expectFailure(() => asRole(db, 'anon', null, () => sql(`select public.mfa_settings_set('{}')`))),
    ).toMatch(/permission denied/)
  })
})

describe('Super Admin de suite', () => {
  const superAdmin = (aal: 'aal1' | 'aal2') =>
    ({ sub: SUPER_ADMIN_ID, email: 'dcalagua@ebim.pe', aal }) as unknown as Claims
  const isSuper = async (claims: Claims) =>
    (await as(claims, `select ebim.is_suite_super_admin() as ok`))[0]?.ok === true

  it('sin factor sigue como hoy; con factor verificado exige AAL2', async () => {
    await clearFactors()
    expect(await isSuper(superAdmin('aal1'))).toBe(true)
    await addFactor(SUPER_ADMIN_ID)
    expect(await isSuper(superAdmin('aal1'))).toBe(false)
    expect(await isSuper(superAdmin('aal2'))).toBe(true)
    await clearFactors()
  })
})
