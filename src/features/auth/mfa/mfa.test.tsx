import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test/render'
import { COMPANY_A, ORG, createFakeSupabase, makeSession } from '@/test/supabaseMock'

/**
 * MFA fase 3 (front): la puerta del segundo factor, el diálogo de la cuenta, la
 * política por rol y la recuperación de un miembro. La regla la decide la base
 * (`my_mfa_status`); el simulador la calcula igual: AAL2, o sin factor y sin rol
 * obligado.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }))
vi.mock('@/shared/lib/supabase', () => ({
  tryGetSupabaseClient: () => holder.client,
  getSupabaseClient: () => holder.client,
  tryGetStorefrontClient: () => holder.client,
  tryGetStorefrontRpcClient: () => holder.client,
  getStorefrontClient: () => holder.client,
}))
const { MfaGate } = await import('./MfaGate')
const { TwoFactorDialog } = await import('./TwoFactorDialog')
const { mfaErrorKey } = await import('./mfaApi')
const { MfaPolicySection } = await import('@/features/admin/settings/MfaPolicySection')
const { MemberMfaResetDialog } = await import('@/features/admin/settings/MemberMfaResetDialog')
const { MembersSection } = await import('@/features/admin/settings/MembersSection')

type Fake = ReturnType<typeof createFakeSupabase>

function setup(options: Parameters<typeof createFakeSupabase>[0] = {}): Fake {
  const fake = createFakeSupabase({ session: makeSession(), ...options })
  holder.client = fake
  return fake
}

const withFactor = {
  factors: [{ id: 'factor-1', factor_type: 'totp' as const, status: 'verified' as const, friendly_name: 'Celular de trabajo' }],
}
const protegido = <p>Backoffice protegido</p>

async function typeCode(code: string) {
  const user = userEvent.setup()
  const field = await screen.findByLabelText('Código de 6 dígitos')
  await user.clear(field)
  await user.type(field, code)
  return user
}

describe('MfaGate · la puerta del segundo factor', () => {
  it('sin factor y sin rol obligado: entra directo, como siempre', async () => {
    setup()
    renderWithProviders(<MfaGate>{protegido}</MfaGate>, { liveSession: true })
    expect(await screen.findByText('Backoffice protegido')).toBeInTheDocument()
  })

  it('con factor y sesión de un solo paso: pide el código; uno malo no entra, el bueno sí', async () => {
    const fake = setup({ mfa: withFactor })
    renderWithProviders(<MfaGate>{protegido}</MfaGate>, { liveSession: true })

    expect(await screen.findByText('Verificación en dos pasos')).toBeInTheDocument()
    expect(screen.queryByText('Backoffice protegido')).not.toBeInTheDocument()

    let user = await typeCode('000000')
    await user.click(screen.getByRole('button', { name: 'Verificar y entrar' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('El código no es correcto')
    expect(screen.queryByText('Backoffice protegido')).not.toBeInTheDocument()

    user = await typeCode(fake.state.mfa.code)
    await user.click(screen.getByRole('button', { name: 'Verificar y entrar' }))
    expect(await screen.findByText('Backoffice protegido')).toBeInTheDocument()
  })

  it('rol obligado sin factor: pide vincular la app (QR y clave), y entra tras el primer código', async () => {
    const fake = setup({ mfa: { roleRequired: true } })
    renderWithProviders(<MfaGate>{protegido}</MfaGate>, { liveSession: true })

    expect(await screen.findByText('Activa la verificación en dos pasos')).toBeInTheDocument()
    expect(await screen.findByRole('img', { name: 'Código QR para vincular la app autenticadora' })).toBeInTheDocument()
    expect(screen.getByTestId('mfa-secret')).toHaveTextContent('JBSWY3DPEHPK3PXP')

    const user = await typeCode(fake.state.mfa.code)
    await user.click(screen.getByRole('button', { name: 'Activar verificación' }))

    expect(await screen.findByText('Backoffice protegido')).toBeInTheDocument()
    expect(fake.state.mfa.factors).toEqual([expect.objectContaining({ status: 'verified' })])
  })

  it('el código solo admite 6 dígitos', async () => {
    setup({ mfa: withFactor })
    renderWithProviders(<MfaGate>{protegido}</MfaGate>, { liveSession: true })
    await typeCode('12ab34567')
    expect(screen.getByLabelText('Código de 6 dígitos')).toHaveValue('123456')
  })

  it('siempre deja ayuda y salida, aunque no pueda entrar', async () => {
    const fake = setup({ mfa: { roleRequired: true } })
    renderWithProviders(<MfaGate>{protegido}</MfaGate>, { liveSession: true })

    expect(await screen.findByText(/Perdiste o cambiaste de celular/)).toBeInTheDocument()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Cerrar sesión' }))
    await waitFor(() => expect(fake.state.session).toBeNull())
  })

  it('salir y volver a entrar pide el código sin recargar: no reutiliza el «cumple» de la sesión anterior', async () => {
    // Caso real en QAS (2026-12-15): entró sin app, la activó, salió y volvió a
    // entrar; la puerta dejaba pasar con la respuesta en caché y el código solo
    // aparecía al recargar.
    const fake = setup()
    renderWithProviders(<MfaGate>{protegido}</MfaGate>, { liveSession: true })
    expect(await screen.findByText('Backoffice protegido')).toBeInTheDocument()

    fake.state.mfa.factors.push({ id: 'factor-1', factor_type: 'totp', status: 'verified' })
    // Dos momentos, como en la app: salir (la pantalla pasa por «sin sesión») y entrar.
    await act(async () => {
      await fake.auth.signOut()
    })
    await act(async () => {
      await fake.auth.signInWithPassword({ email: 'duenio@negocio.com', password: 'buena' })
    })

    expect(await screen.findByRole('button', { name: 'Verificar y entrar' })).toBeInTheDocument()
    expect(screen.queryByText('Backoffice protegido')).not.toBeInTheDocument()
  })

  it('si no puede consultar el estado, no deja pasar: enseña el error', async () => {
    setup({ rpc: { my_mfa_status: () => { throw new Error('caida') } } })
    renderWithProviders(<MfaGate>{protegido}</MfaGate>, { liveSession: true })
    expect(await screen.findByRole('button', { name: /reintentar/i })).toBeInTheDocument()
    expect(screen.queryByText('Backoffice protegido')).not.toBeInTheDocument()
  })
})

describe('TwoFactorDialog · desde el menú de la cuenta', () => {
  it('activarla: nombre del dispositivo, QR, primer código; queda activada y se registra', async () => {
    const fake = setup()
    renderWithProviders(<TwoFactorDialog open onClose={() => {}} />, { liveSession: true })
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByText('Desactivada')).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(within(dialog).getByRole('button', { name: 'Activar' }))
    const nombre = within(dialog).getByLabelText('Nombre del dispositivo')
    await user.clear(nombre)
    await user.type(nombre, 'Celular personal')
    await user.click(within(dialog).getByRole('button', { name: 'Continuar' }))
    await typeCode(fake.state.mfa.code)
    await user.click(within(dialog).getByRole('button', { name: 'Activar verificación' }))

    expect(await within(dialog).findByText('Activada')).toBeInTheDocument()
    expect(within(dialog).getByText('Celular personal')).toBeInTheDocument()
    expect(fake.state.rpcCalls.find((c) => c.name === 'mfa_record_event')?.args).toEqual({ p_event: 'factor_added' })
  })

  it('quitar un dispositivo pide el código antes y deja registro', async () => {
    const fake = setup({ mfa: withFactor, session: makeSession({ claims: { aal: 'aal2' } }) })
    renderWithProviders(<TwoFactorDialog open onClose={() => {}} />, { liveSession: true })
    const dialog = await screen.findByRole('dialog')
    const user = userEvent.setup()
    await user.click(await within(dialog).findByRole('button', { name: 'Quitar Celular de trabajo' }))

    expect(fake.state.mfa.factors).toHaveLength(1)
    await typeCode(fake.state.mfa.code)
    await user.click(within(dialog).getByRole('button', { name: 'Quitar' }))
    await waitFor(() => expect(fake.state.mfa.factors).toHaveLength(0))
    expect(fake.state.rpcCalls.find((c) => c.name === 'mfa_record_event')?.args).toEqual({ p_event: 'factor_removed' })
  })

  it('si su rol la exige, puede agregar otro dispositivo pero no quitar el último', async () => {
    setup({ mfa: { ...withFactor, roleRequired: true }, session: makeSession({ claims: { aal: 'aal2' } }) })
    renderWithProviders(<TwoFactorDialog open onClose={() => {}} />, { liveSession: true })
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByRole('button', { name: 'Agregar otro dispositivo' })).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /^Quitar/ })).not.toBeInTheDocument()
    expect(within(dialog).getByText(/Tu rol la exige/)).toBeInTheDocument()
  })
})

describe('MfaPolicySection · roles obligados por sociedad', () => {
  it('muestra la política guardada y manda solo los roles, sin tenant', async () => {
    const fake = setup({
      tables: { mfa_settings: [{ organization_id: ORG, company_id: COMPANY_A, required_roles: ['owner'] }] },
      rpc: { mfa_settings_set: () => null },
    })
    renderWithProviders(<MfaPolicySection companyId={COMPANY_A} canManage />, { liveSession: true })

    expect(await screen.findByRole('checkbox', { name: 'Propietario' })).toBeChecked()
    const user = userEvent.setup()
    await user.click(screen.getByRole('checkbox', { name: 'Administrador' }))
    await user.click(screen.getByRole('button', { name: 'Guardar política' }))

    await waitFor(() =>
      expect(fake.state.rpcCalls.find((c) => c.name === 'mfa_settings_set')?.args).toEqual({
        p_required_roles: ['owner', 'admin'],
        p_grace_days: 0,
      }),
    )
  })

  it('si la base no deja obligar tu propio rol sin factor, lo explica', async () => {
    setup({
      rpc: {
        mfa_settings_set: () => {
          throw { message: 'MFA_ACTIVA_TU_FACTOR: verifica tu app', code: '22023' }
        },
      },
    })
    renderWithProviders(<MfaPolicySection companyId={COMPANY_A} canManage />, { liveSession: true })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('checkbox', { name: 'Propietario' }))
    await user.click(screen.getByRole('button', { name: 'Guardar política' }))
    expect(await screen.findByText(/primero activa y verifica tu app/)).toBeInTheDocument()
  })

  it('sin permiso de administrar, solo se ve', async () => {
    setup()
    renderWithProviders(<MfaPolicySection companyId={COMPANY_A} canManage={false} />, { liveSession: true })
    expect(await screen.findByRole('checkbox', { name: 'Propietario' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Guardar política' })).not.toBeInTheDocument()
  })
})

describe('MFA-04 · días de gracia', () => {
  it('la política manda el plazo elegido y muestra desde cuándo se exige cada rol pendiente', async () => {
    const fake = setup({
      tables: {
        mfa_settings: [
          { organization_id: ORG, company_id: COMPANY_A, required_roles: [], pending: { viewer: '2099-01-20T00:00:00Z' }, grace_days: 7 },
        ],
      },
      rpc: { mfa_settings_set: () => null },
    })
    renderWithProviders(<MfaPolicySection companyId={COMPANY_A} canManage />, { liveSession: true })
    expect(await screen.findByRole('checkbox', { name: /Solo lectura — se exige desde el/ })).toBeChecked()

    const user = userEvent.setup()
    await user.click(screen.getByRole('checkbox', { name: 'Catálogo' }))
    await user.click(screen.getByRole('button', { name: 'Guardar política' }))
    await waitFor(() =>
      expect(fake.state.rpcCalls.find((c) => c.name === 'mfa_settings_set')?.args).toEqual({
        p_required_roles: ['viewer', 'catalog'],
        p_grace_days: 7,
      }),
    )
  })

  it('con plazo vigente y sin app: entra, pero ve el aviso con la fecha', async () => {
    setup({
      rpc: {
        my_mfa_status: () => ({
          aal: 'aal1', has_factor: false, role: 'viewer', role_required: false,
          grace_until: '2099-01-20T00:00:00Z', required: false, satisfied: true,
        }),
      },
    })
    renderWithProviders(<MfaGate>{protegido}</MfaGate>, { liveSession: true })
    expect(await screen.findByText('Backoffice protegido')).toBeInTheDocument()
    expect(screen.getByText(/Tu rol exigirá la verificación en dos pasos desde el/)).toBeInTheDocument()
  })
})

describe('MFA-10 · quién tiene la verificación', () => {
  const miembro = (id: string, email: string, role: string) => ({
    // El esquema de miembros exige uuid también en `id`.
    id: id.replace(/^6/, '7'), organization_id: ORG, company_id: COMPANY_A, user_id: id, email, role, status: 'active',
    created_at: '2026-12-01T00:00:00Z',
  })
  const CON = '66666666-6666-4666-8666-666666666661'
  const SIN = '66666666-6666-4666-8666-666666666662'

  it('quien administra ve en Usuarios quién la tiene activada y quién no', async () => {
    setup({
      tables: { tenant_members: [miembro(CON, 'con@negocio.com', 'catalog'), miembro(SIN, 'sin@negocio.com', 'viewer')] },
      rpc: {
        mfa_team_status: () => [
          { user_id: CON, has_factor: true, factors: 1 },
          { user_id: SIN, has_factor: false, factors: 0 },
        ],
      },
    })
    renderWithProviders(<MembersSection organizationId={ORG} companyId={COMPANY_A} canManage currentUserId={null} />, {
      liveSession: true,
    })
    const fila = async (email: string) => (await screen.findByText(email)).closest('tr') as HTMLElement
    expect(within(await fila('con@negocio.com')).getByText('Activada')).toBeInTheDocument()
    expect(within(await fila('sin@negocio.com')).getByText('Sin activar')).toBeInTheDocument()
  })

  it('sin permiso de administrar, la columna no aparece ni se consulta', async () => {
    const fake = setup({ tables: { tenant_members: [miembro(CON, 'con@negocio.com', 'catalog')] } })
    renderWithProviders(<MembersSection organizationId={ORG} companyId={COMPANY_A} canManage={false} currentUserId={null} />, {
      liveSession: true,
    })
    await screen.findByText('con@negocio.com')
    expect(screen.queryByText('Verificación')).not.toBeInTheDocument()
    expect(fake.state.rpcCalls.some((c) => c.name === 'mfa_team_status')).toBe(false)
  })
})

describe('MFA-06 · límite de intentos', () => {
  it('tras 5 códigos malos seguidos pausa el formulario y lo dice', async () => {
    setup({ mfa: withFactor })
    renderWithProviders(<MfaGate>{protegido}</MfaGate>, { liveSession: true })
    for (let i = 0; i < 5; i += 1) {
      const user = await typeCode('000000')
      await user.click(screen.getByRole('button', { name: 'Verificar y entrar' }))
      await screen.findByRole('alert')
    }
    expect(await screen.findByText(/Demasiados códigos incorrectos/)).toBeInTheDocument()
    expect(screen.getByLabelText('Código de 6 dígitos')).toBeDisabled()
    expect(screen.getByRole('button', { name: /Espera [0-9]+ s/ })).toBeDisabled()
  })
})

describe('MemberMfaResetDialog · recuperación de un miembro', () => {
  const member = { userId: '66666666-6666-4666-8666-666666666666', email: 'visor@negocio.com' }

  it('sin factor propio no puede: primero activa el suyo', async () => {
    setup()
    renderWithProviders(<MemberMfaResetDialog member={member} onClose={() => {}} />, { liveSession: true })
    expect(await screen.findByText(/primero activa tu propia verificación/)).toBeInTheDocument()
  })

  it('pide motivo y TU código; luego llama a la base con el miembro y el motivo', async () => {
    const fake = setup({
      mfa: withFactor,
      session: makeSession({ claims: { aal: 'aal2' } }),
      rpc: { mfa_reset_member: () => ({ factors_removed: 1, sessions_revoked: 2 }) },
    })
    const onClose = vi.fn()
    renderWithProviders(<MemberMfaResetDialog member={member} onClose={onClose} />, { liveSession: true })

    const user = userEvent.setup()
    expect(screen.queryByLabelText('Código de 6 dígitos')).not.toBeInTheDocument()
    await user.type(await screen.findByLabelText(/Cómo verificaste a la persona/), 'Llamé a su anexo y confirmó')
    await typeCode(fake.state.mfa.code)
    await user.click(screen.getByRole('button', { name: 'Restablecer' }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(fake.state.rpcCalls.find((c) => c.name === 'mfa_reset_member')?.args).toEqual({
      p_user_id: member.userId,
      p_reason: 'Llamé a su anexo y confirmó',
    })
  })
})

describe('mfaErrorKey', () => {
  it.each([
    [{ code: 'mfa_verification_failed', message: 'Invalid TOTP code entered' }, 'mfa.error.invalidCode'],
    [{ code: 'mfa_challenge_expired', message: 'Challenge expired' }, 'mfa.error.expired'],
    [{ message: 'MFA_VERIFICACION_RECIENTE: vuelve a ingresar' }, 'mfa.error.recent'],
    [{ message: 'MFA_RESET_OWNER: operador' }, 'mfa.error.resetOwner'],
    [{ message: 'SESION_REVOCADA: se cerró' }, 'mfa.error.sessionRevoked'],
    [{ message: 'algo raro' }, 'mfa.error.generic'],
    [null, 'mfa.error.generic'],
  ])('%j → %s', (error, key) => {
    expect(mfaErrorKey(error)).toBe(key)
  })
})
