// @vitest-environment node
/**
 * MFA · días de gracia, estado del equipo y avisos de cambios de factor
 * (migración `20261215170000_mfa_team_events_grace.sql`; MFA-04, MFA-10, MFA-11).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { TENANT_A, TENANT_B, asRole, claimsFor, createTestDatabase, expectFailure } from './harness.ts'

type Row = Record<string, unknown>
type Claims = ReturnType<typeof claimsFor>

let db: PGlite

const VIEWER = { id: '0a000000-0000-4000-8000-0000000000d1', email: 'visor@tenant-a.com' }

async function sql(query: string, params: unknown[] = []): Promise<Row[]> {
  return (await db.query<Row>(query, params)).rows
}
async function svc(query: string, params: unknown[] = []): Promise<Row[]> {
  return asRole(db, 'service_role', null, () => sql(query, params))
}
async function as(claims: Claims, query: string, params: unknown[] = []): Promise<Row[]> {
  return asRole(db, 'authenticated', claims, () => sql(query, params))
}
const owner = (aal: 'aal1' | 'aal2' = 'aal2') => claimsFor(TENANT_A, { aal } as Partial<Claims>)
const viewer = (aal: 'aal1' | 'aal2' = 'aal1') =>
  claimsFor(TENANT_A, { sub: VIEWER.id, email: VIEWER.email, aal } as Partial<Claims>)
const canAccess = async (c: Claims) =>
  (await as(c, `select ebim.can_access($1, $2) as ok`, [TENANT_A.organizationId, TENANT_A.companyId]))[0]?.ok === true
const status = async (c: Claims) => (await as(c, `select public.my_mfa_status() as s`))[0]?.s as Row
const setPolicy = async (c: Claims, roles: string, grace = 0) =>
  (await as(c, `select public.mfa_settings_set($1::public.app_role[], $2) as r`, [roles, grace]))[0]?.r as Row
const reset = async () => {
  await svc(`delete from public.mfa_settings`)
  await sql(`delete from auth.mfa_factors`)
}

beforeAll(async () => {
  db = await createTestDatabase()
  for (const tenant of [TENANT_A, TENANT_B]) {
    await svc(`select public.bootstrap_tenant($1, $2, $3, $4, $5, $6, $7, 'Tienda', 'PEN')`, [
      tenant.organizationId, tenant.companyId, tenant.slug, tenant.slug,
      tenant.adminEmail, tenant.ownerId, tenant.storeSlug,
    ])
  }
  await sql(`insert into auth.users (id, email) values ($1, $2), ($3, $4)`, [
    VIEWER.id, VIEWER.email, TENANT_A.ownerId, TENANT_A.adminEmail,
  ])
  await svc(
    `insert into public.tenant_members (organization_id, company_id, user_id, email, role)
     values ($1, $2, $3, $4, 'viewer')`,
    [TENANT_A.organizationId, TENANT_A.companyId, VIEWER.id, VIEWER.email],
  )
}, 180_000)

afterAll(async () => {
  await db?.close()
})

describe('días de gracia (MFA-04)', () => {
  it('con plazo, el rol nuevo entra sin código y ve hasta cuándo; vencido, queda bloqueado', async () => {
    await reset()
    const r = await setPolicy(owner(), '{viewer}', 7)
    expect(r.required_roles).toEqual([])
    expect(Object.keys(r.pending as Row)).toEqual(['viewer'])

    expect(await canAccess(viewer())).toBe(true)
    const s = await status(viewer())
    expect(s).toMatchObject({ role_required: false, satisfied: true })
    expect(new Date(String(s.grace_until)).getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000)

    // Vence el plazo: la regla mira la hora, no hace falta ningún proceso.
    await svc(`update public.mfa_settings set pending = jsonb_build_object('viewer', now() - interval '1 minute')`)
    expect(await canAccess(viewer())).toBe(false)
    expect(await status(viewer())).toMatchObject({ role_required: true, satisfied: false, grace_until: null })
  })

  it('sin plazo, el rol se exige en el acto', async () => {
    await reset()
    const r = await setPolicy(owner(), '{viewer}', 0)
    expect(r.required_roles).toEqual(['viewer'])
    expect(await canAccess(viewer())).toBe(false)
  })

  it('volver a guardar no alarga un plazo ni le da plazo a lo que ya se exigía', async () => {
    await reset()
    await setPolicy(owner(), '{viewer}', 0)
    const r1 = await setPolicy(owner(), '{viewer,catalog}', 14)
    expect(r1.required_roles).toEqual(['viewer'])
    const until = (r1.pending as Row).catalog
    const r2 = await setPolicy(owner(), '{viewer,catalog}', 30)
    expect((r2.pending as Row).catalog).toBe(until)
    expect(r2.required_roles).toEqual(['viewer'])
  })

  it('con plazo se puede incluir el propio rol aún sin factor; sin plazo, no', async () => {
    await reset()
    const r = await setPolicy(owner('aal1'), '{owner}', 7)
    expect(Object.keys(r.pending as Row)).toEqual(['owner'])
    await reset()
    expect(await expectFailure(() => setPolicy(owner('aal1'), '{owner}', 0))).toMatch(/MFA_ACTIVA_TU_FACTOR/)
  })

  it('el plazo va de 0 a 30 días', async () => {
    await reset()
    expect(await expectFailure(() => setPolicy(owner(), '{viewer}', 31))).toMatch(/MFA_GRACIA_INVALIDA/)
  })
})

describe('estado del equipo (MFA-10)', () => {
  it('owner/admin ve quién de su sociedad tiene app; nada de la otra sociedad', async () => {
    await reset()
    await sql(`insert into auth.mfa_factors (user_id, status) values ($1, 'verified')`, [VIEWER.id])
    const rows = await as(owner(), `select user_id, has_factor, factors from public.mfa_team_status() order by factors desc`)
    expect(rows).toEqual([
      { user_id: VIEWER.id, has_factor: true, factors: 1 },
      { user_id: TENANT_A.ownerId, has_factor: false, factors: 0 },
    ])
    expect(rows.some((r) => r.user_id === TENANT_B.ownerId)).toBe(false)
  })

  it('un viewer no lo ve', async () => {
    await reset()
    expect(await expectFailure(() => as(viewer(), `select * from public.mfa_team_status()`))).toMatch(/MFA_NO_AUTORIZADO/)
  })
})

describe('avisos de cambios del propio factor (MFA-11)', () => {
  const emails = () =>
    svc(`select kind, to_address from public.notification_emails where kind like 'member.mfa_%abled' order by created_at`)

  it('no se registra un alta sin una app vinculada de verdad', async () => {
    await reset()
    expect(await expectFailure(() => as(viewer(), `select public.mfa_record_event('factor_added')`))).toMatch(
      /MFA_EVENTO_INVALIDO/,
    )
  })

  it('alta y baja quedan en la bitácora y avisan al correo de la cuenta, una vez por minuto', async () => {
    await reset()
    await svc(`delete from public.notification_emails`)
    await sql(`insert into auth.mfa_factors (user_id, status) values ($1, 'verified')`, [VIEWER.id])
    await as(viewer('aal2'), `select public.mfa_record_event('factor_added')`)
    await as(viewer('aal2'), `select public.mfa_record_event('factor_added')`)
    await as(viewer('aal2'), `select public.mfa_record_event('factor_removed')`)

    expect(await emails()).toEqual([
      { kind: 'member.mfa_enabled', to_address: VIEWER.email },
      { kind: 'member.mfa_disabled', to_address: VIEWER.email },
    ])
    const audit = await svc(
      `select action from public.audit_log where organization_id = $1 and action like 'mfa.factor_%' order by occurred_at`,
      [TENANT_A.organizationId],
    )
    expect(audit.map((a) => a.action)).toEqual(['mfa.factor_added', 'mfa.factor_added', 'mfa.factor_removed'])
  })

  it('un evento desconocido se rechaza', async () => {
    expect(await expectFailure(() => as(viewer(), `select public.mfa_record_event('cualquiera')`))).toMatch(
      /MFA_EVENTO_INVALIDO/,
    )
  })
})
