// @vitest-environment node
/**
 * MFA, fase 2 (migración `20261215110000_mfa_sessions_recovery.sql`).
 *
 *  1. **Sesión viva** (`ebim.session_is_active`): un token cuya sesión se cerró
 *     ya no abre las RPC críticas, aunque su firma siga siendo válida.
 *  2. **Verificación reciente** (`ebim.mfa_verified_within`): AAL2 con un reto
 *     TOTP de hace poco, leído del claim `amr`.
 *  3. **Recuperación** (`mfa_reset_member`): owner/admin con reto reciente quita
 *     el factor de un miembro, le cierra TODAS las sesiones, audita y avisa; y
 *     no puede hacerlo consigo mismo, con el owner ni con quien trabaja en otra
 *     organización.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { TENANT_A, TENANT_B, asRole, claimsFor, createTestDatabase, expectFailure } from './harness.ts'

type Row = Record<string, unknown>
type Claims = ReturnType<typeof claimsFor>

let db: PGlite

const ADMIN = { id: '0a000000-0000-4000-8000-0000000000e1', email: 'admin2@tenant-a.com', role: 'admin' }
const VIEWER = { id: '0a000000-0000-4000-8000-0000000000e2', email: 'visor@tenant-a.com', role: 'viewer' }
/** Miembro de A que también trabaja en B. */
const SHARED = { id: '0a000000-0000-4000-8000-0000000000e3', email: 'compartido@tenant-a.com', role: 'catalog' }
const OTHER_USER = '0a000000-0000-4000-8000-0000000000e9'
/** Miembro de A con una membresía REVOCADA en otra sociedad de la misma organización. */
const OTRA_SOCIEDAD = { id: '0a000000-0000-4000-8000-0000000000e4', email: 'otra-sociedad@tenant-a.com', role: 'viewer' }
/** Miembro de A cuya cuenta de Auth es del operador de la plataforma. */
const OPERADOR = { id: '0a000000-0000-4000-8000-0000000000e5', email: 'alias@tenant-a.com', role: 'viewer' }
const OTRA_COMPANIA = '0a000000-0000-4000-8000-0000000000c9'

const now = () => Math.floor(Date.now() / 1000)

async function sql(query: string, params: unknown[] = []): Promise<Row[]> {
  return (await db.query<Row>(query, params)).rows
}
async function svc(query: string, params: unknown[] = []): Promise<Row[]> {
  return asRole(db, 'service_role', null, () => sql(query, params))
}
async function as(claims: Claims, query: string, params: unknown[] = []): Promise<Row[]> {
  return asRole(db, 'authenticated', claims, () => sql(query, params))
}

/** Abre una sesión en auth.sessions (como el servidor de Auth) y devuelve su id. */
async function openSession(userId: string, notAfter: string | null = null): Promise<string> {
  const rows = await sql(`insert into auth.sessions (user_id, not_after) values ($1, $2) returning id`, [userId, notAfter])
  return String(rows[0]?.id)
}

interface ClaimOptions {
  user?: { id: string; email: string }
  aal?: 'aal1' | 'aal2'
  totpSecondsAgo?: number | null
  sessionId?: string | null
}
function claims(opts: ClaimOptions = {}): Claims {
  const user = opts.user ?? { id: TENANT_A.ownerId, email: TENANT_A.adminEmail }
  const amr: Array<Record<string, unknown>> = [{ method: 'password', timestamp: now() - 3600 }]
  if (opts.totpSecondsAgo != null) amr.push({ method: 'totp', timestamp: now() - opts.totpSecondsAgo })
  return claimsFor(TENANT_A, {
    sub: user.id,
    email: user.email,
    aal: opts.aal ?? 'aal1',
    amr,
    ...(opts.sessionId ? { session_id: opts.sessionId } : {}),
  } as Partial<Claims>)
}
/** Owner en AAL2 con reto de hace un minuto y sesión viva: el caso que SÍ puede recuperar. */
async function ownerFresh(): Promise<Claims> {
  return claims({ aal: 'aal2', totpSecondsAgo: 60, sessionId: await openSession(TENANT_A.ownerId) })
}

async function reset(caller: Claims, userId: string, reason = 'Verificado por teléfono con su jefe directo'): Promise<Row> {
  const rows = await as(caller, `select public.mfa_reset_member($1, $2) as r`, [userId, reason])
  return rows[0]?.r as Row
}
async function failure(run: () => Promise<unknown>): Promise<string> {
  return expectFailure(run)
}

beforeAll(async () => {
  db = await createTestDatabase()
  for (const tenant of [TENANT_A, TENANT_B]) {
    await svc(`select public.bootstrap_tenant($1, $2, $3, $4, $5, $6, $7, 'Tienda', 'PEN')`, [
      tenant.organizationId, tenant.companyId, tenant.slug, tenant.slug,
      tenant.adminEmail, tenant.ownerId, tenant.storeSlug,
    ])
  }
  for (const m of [ADMIN, VIEWER, SHARED, OTRA_SOCIEDAD, OPERADOR]) {
    // La cuenta de Auth: de aquí sale el correo del aviso (no de tenant_members).
    await sql(`insert into auth.users (id, email) values ($1, $2)`, [
      m.id, m === OPERADOR ? 'soporte@ebim.pe' : m.email,
    ])
    await svc(
      `insert into public.tenant_members (organization_id, company_id, user_id, email, role)
       values ($1, $2, $3, $4, $5::public.app_role)`,
      [TENANT_A.organizationId, TENANT_A.companyId, m.id, m.email, m.role],
    )
  }
  await svc(
    `insert into public.tenant_members (organization_id, company_id, user_id, email, role)
     values ($1, $2, $3, $4, 'viewer')`,
    [TENANT_B.organizationId, TENANT_B.companyId, SHARED.id, SHARED.email],
  )
  await svc(
    `insert into public.tenant_members (organization_id, company_id, user_id, email, role, status)
     values ($1, $2, $3, $4, 'viewer', 'revoked')`,
    [TENANT_A.organizationId, OTRA_COMPANIA, OTRA_SOCIEDAD.id, OTRA_SOCIEDAD.email],
  )
}, 180_000)

afterAll(async () => {
  await db?.close()
})

describe('ebim.session_is_active', () => {
  const active = async (c: Claims) => (await as(c, `select ebim.session_is_active() as ok`))[0]?.ok === true

  it('sin session_id (token de terceros) se acepta: la firma ya la validó la plataforma', async () => {
    expect(await active(claims())).toBe(true)
  })

  it('con la sesión abierta, sí; cerrada, vencida o de otra persona, no', async () => {
    const open = await openSession(TENANT_A.ownerId)
    expect(await active(claims({ sessionId: open }))).toBe(true)

    await sql(`delete from auth.sessions where id = $1`, [open])
    expect(await active(claims({ sessionId: open }))).toBe(false)

    const expired = await openSession(TENANT_A.ownerId, new Date(Date.now() - 60_000).toISOString())
    expect(await active(claims({ sessionId: expired }))).toBe(false)

    const ajena = await openSession(OTHER_USER)
    expect(await active(claims({ sessionId: ajena }))).toBe(false)
  })
})

describe('ebim.mfa_verified_within', () => {
  const within = async (c: Claims, s = 900) =>
    (await as(c, `select ebim.mfa_verified_within($1) as ok`, [s]))[0]?.ok === true

  it('AAL2 con reto TOTP reciente, sí', async () => {
    expect(await within(claims({ aal: 'aal2', totpSecondsAgo: 60 }))).toBe(true)
  })

  it('reto viejo, solo contraseña, AAL1 o timestamp malformado: no', async () => {
    expect(await within(claims({ aal: 'aal2', totpSecondsAgo: 2000 }))).toBe(false)
    expect(await within(claims({ aal: 'aal2', totpSecondsAgo: null }))).toBe(false)
    expect(await within(claims({ aal: 'aal1', totpSecondsAgo: 60 }))).toBe(false)
    const raro = claimsFor(TENANT_A, { aal: 'aal2', amr: [{ method: 'totp', timestamp: 'ayer' }] } as Partial<Claims>)
    expect(await within(raro)).toBe(false)
  })
})

describe('mfa_settings_set con la sesión cerrada', () => {
  it('un token de una sesión ya cerrada no cambia la política', async () => {
    const id = await openSession(TENANT_A.ownerId)
    await sql(`delete from auth.sessions where id = $1`, [id])
    const msg = await failure(() =>
      as(claims({ aal: 'aal2', totpSecondsAgo: 60, sessionId: id }), `select public.mfa_settings_set('{viewer}')`))
    expect(msg).toMatch(/SESION_REVOCADA/)
  })
})

describe('mfa_reset_member · quién y cuándo', () => {
  it('un viewer no recupera a nadie', async () => {
    const c = claims({ user: VIEWER, aal: 'aal2', totpSecondsAgo: 60 })
    expect(await failure(() => reset(c, ADMIN.id))).toMatch(/MFA_NO_AUTORIZADO/)
  })

  it('sin reto TOTP reciente, ni en AAL1 ni con un AAL2 de hace rato', async () => {
    expect(await failure(() => reset(claims({ aal: 'aal1' }), VIEWER.id))).toMatch(/MFA_VERIFICACION_RECIENTE/)
    expect(await failure(() => reset(claims({ aal: 'aal2', totpSecondsAgo: 3600 }), VIEWER.id)))
      .toMatch(/MFA_VERIFICACION_RECIENTE/)
  })

  it('con la sesión del que recupera ya cerrada, tampoco', async () => {
    const id = await openSession(TENANT_A.ownerId)
    await sql(`delete from auth.sessions where id = $1`, [id])
    const c = claims({ aal: 'aal2', totpSecondsAgo: 60, sessionId: id })
    expect(await failure(() => reset(c, VIEWER.id))).toMatch(/SESION_REVOCADA/)
  })

  it('exige un motivo de 10 a 300 caracteres', async () => {
    expect(await failure(async () => reset(await ownerFresh(), VIEWER.id, 'perdido'))).toMatch(/MOTIVO_REQUERIDO/)
    expect(await failure(async () => reset(await ownerFresh(), VIEWER.id, 'x'.repeat(301)))).toMatch(/MOTIVO_REQUERIDO/)
  })

  it('no sobre uno mismo, ni sobre el owner, ni fuera de la sociedad', async () => {
    expect(await failure(async () => reset(await ownerFresh(), TENANT_A.ownerId))).toMatch(/MFA_RESET_PROPIO/)

    const admin = claims({ user: ADMIN, aal: 'aal2', totpSecondsAgo: 60 })
    expect(await failure(() => reset(admin, TENANT_A.ownerId))).toMatch(/MFA_RESET_OWNER/)

    expect(await failure(async () => reset(await ownerFresh(), TENANT_B.ownerId))).toMatch(/MIEMBRO_NO_ENCONTRADO/)
    expect(await failure(async () => reset(await ownerFresh(), OTHER_USER))).toMatch(/MIEMBRO_NO_ENCONTRADO/)
  })

  it('no sobre quien también trabaja en otra organización', async () => {
    expect(await failure(async () => reset(await ownerFresh(), SHARED.id))).toMatch(/MFA_RESET_OTRA_ORGANIZACION/)
  })

  it('no sobre el operador de la plataforma, aunque figure con otro correo en el tenant', async () => {
    expect(await failure(async () => reset(await ownerFresh(), OPERADOR.id))).toMatch(/MFA_RESET_OPERADOR/)
  })

  it('no sobre quien tiene otra membresía, aunque esté revocada y en la misma organización', async () => {
    expect(await failure(async () => reset(await ownerFresh(), OTRA_SOCIEDAD.id))).toMatch(/MFA_RESET_OTRA_ORGANIZACION/)
  })

  it('anon no puede llamarla', async () => {
    const msg = await failure(() =>
      asRole(db, 'anon', null, () => sql(`select public.mfa_reset_member($1, 'motivo suficiente')`, [VIEWER.id])))
    expect(msg).toMatch(/permission denied/)
  })
})

describe('mfa_reset_member · lo que hace', () => {
  it('quita sus factores, cierra todas sus sesiones, audita y avisa; nada de otros', async () => {
    await sql(`delete from auth.mfa_factors`)
    await sql(`delete from auth.sessions`)
    await sql(`insert into auth.mfa_factors (user_id, status) values ($1, 'verified'), ($1, 'unverified')`, [VIEWER.id])
    await sql(`insert into auth.mfa_factors (user_id, status) values ($1, 'verified')`, [ADMIN.id])
    const viewerSession = await openSession(VIEWER.id)
    await openSession(VIEWER.id)
    const adminSession = await openSession(ADMIN.id)

    const caller = await ownerFresh()
    expect(await reset(caller, VIEWER.id)).toEqual({ factors_removed: 2, sessions_revoked: 2 })

    expect(await sql(`select count(*)::int n from auth.mfa_factors where user_id = $1`, [VIEWER.id]))
      .toEqual([{ n: 0 }])
    expect(await sql(`select count(*)::int n from auth.sessions where user_id = $1`, [VIEWER.id]))
      .toEqual([{ n: 0 }])
    // Los demás, intactos.
    expect(await sql(`select count(*)::int n from auth.mfa_factors where user_id = $1`, [ADMIN.id]))
      .toEqual([{ n: 1 }])
    expect(await sql(`select count(*)::int n from auth.sessions where id = $1`, [adminSession]))
      .toEqual([{ n: 1 }])

    // El token que tenía la persona ya no abre las RPC críticas.
    const old = claims({ user: VIEWER, sessionId: viewerSession })
    expect((await as(old, `select ebim.session_is_active() as ok`))[0]?.ok).toBe(false)

    const audit = await svc(
      `select changes, metadata, entity_type from public.audit_log
        where organization_id = $1 and action = 'mfa.factor_reset' order by occurred_at desc limit 1`,
      [TENANT_A.organizationId],
    )
    expect(audit[0]?.entity_type).toBe('tenant_member')
    expect(audit[0]?.changes).toEqual({ factors_removed: 2, sessions_revoked: 2 })
    expect(audit[0]?.metadata).toMatchObject({ target_role: 'viewer' })
    expect(String((audit[0]?.metadata as Row).reason)).toMatch(/teléfono/)

    const emails = await svc(
      `select kind, to_address, params from public.notification_emails
        where organization_id = $1 and kind = 'member.mfa_reset'`,
      [TENANT_A.organizationId],
    )
    expect(emails).toEqual([{ kind: 'member.mfa_reset', to_address: VIEWER.email, params: { path: '/app' } }])
  })

  it('un admin también puede recuperar a un miembro que no es owner', async () => {
    await sql(`insert into auth.mfa_factors (user_id, status) values ($1, 'verified')`, [VIEWER.id])
    const admin = claims({ user: ADMIN, aal: 'aal2', totpSecondsAgo: 30, sessionId: await openSession(ADMIN.id) })
    expect(await reset(admin, VIEWER.id)).toMatchObject({ factors_removed: 1 })
  })
})

describe('endurecimiento tras la revisión de seguridad (20261215160000)', () => {
  it('el aviso va al correo de la cuenta de Auth, no a la copia editable del tenant', async () => {
    // El happy path de arriba ya lo dejó en cola: su destino es el de auth.users.
    const emails = await svc(
      `select to_address from public.notification_emails where organization_id = $1 and kind = 'member.mfa_reset'`,
      [TENANT_A.organizationId],
    )
    expect(emails.map((e) => e.to_address)).toContain(VIEWER.email)
  })

  it('la app ya no puede cambiar el correo ni el usuario de una membresía; el rol sí', async () => {
    const owner = claims({ aal: 'aal2' })
    expect(
      await failure(() => as(owner, `update public.tenant_members set email = 'desvio@x.com' where user_id = '${VIEWER.id}'`)),
    ).toMatch(/permission denied/)
    expect(
      await failure(() => as(owner, `update public.tenant_members set user_id = '${OTHER_USER}' where user_id = '${VIEWER.id}'`)),
    ).toMatch(/permission denied/)
    await as(owner, `update public.tenant_members set role = 'catalog' where user_id = '${VIEWER.id}'`)
    await as(owner, `update public.tenant_members set role = 'viewer' where user_id = '${VIEWER.id}'`)
  })

  it('una cuenta @ebim.pe no puede ser miembro de un tenant', async () => {
    const msg = await failure(() =>
      svc(
        `insert into public.tenant_members (organization_id, company_id, user_id, email, role)
         values ($1, $2, gen_random_uuid(), 'alguien@ebim.pe', 'viewer')`,
        [TENANT_A.organizationId, TENANT_A.companyId],
      ),
    )
    expect(msg).toMatch(/tenant_members_not_suite/)
  })

  it('cerrada la sesión, el JWT ya emitido deja de abrir los datos del backoffice', async () => {
    const id = await openSession(TENANT_A.ownerId)
    const viva = claims({ sessionId: id })
    const ver = async (c: Claims) =>
      (await as(c, `select ebim.can_access($1, $2) as ok, cardinality(ebim.member_companies()) as n`, [
        TENANT_A.organizationId, TENANT_A.companyId,
      ]))[0]
    expect(await ver(viva)).toEqual({ ok: true, n: 1 })
    await sql(`delete from auth.sessions where id = $1`, [id])
    expect(await ver(viva)).toEqual({ ok: false, n: 0 })
  })
})
