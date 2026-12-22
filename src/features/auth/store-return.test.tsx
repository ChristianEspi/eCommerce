import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import { renderWithProviders } from '@/test/render'
import { createFakeSupabase, makeSession, type FakeSupabase } from '@/test/supabaseMock'

/**
 * DOM-07 · Acceso de compradores desde el dominio propio (opción B).
 *
 *  · En el dominio, los correos de Auth vuelven a la PLATAFORMA (`?tienda=`),
 *    nunca al dominio del comercio.
 *  · En la plataforma, después de la clave nueva o de confirmar la cuenta, se
 *    ofrece volver a la tienda SOLO con el dominio que da la base, y la sesión
 *    de la plataforma se cierra.
 *  · De vuelta en el login del dominio, un aviso, sin correo ni sesión.
 */

const holder = vi.hoisted(() => ({ client: null as unknown }))

vi.mock('@/shared/lib/supabase', () => ({
  tryGetSupabaseClient: () => holder.client,
  getSupabaseClient: () => holder.client,
  tryGetStorefrontClient: () => holder.client,
  tryGetStorefrontRpcClient: () => holder.client,
  getStorefrontClient: () => holder.client,
}))

vi.mock('@/shared/lib/env', async (original) => ({
  ...(await original<typeof import('@/shared/lib/env')>()),
  PLATFORM_URL: 'https://plataforma.test',
}))

const { setDomainStore } = await import('@/features/storefront/storeHref')
const { authEmailRedirect, domainLoginUrl, storeParamOf, NOTICE_PASSWORD, PlatformUrlMissingError } = await import(
  './storeReturn'
)
const { LoginPage } = await import('./LoginPage')
const { ForgotPasswordPage } = await import('./ForgotPasswordPage')
const { ResetPasswordPage } = await import('./ResetPasswordPage')
const { AccountConfirmedPage } = await import('./AccountConfirmedPage')

const DOMINIO = 'https://www.marathon.pe'

function pintar(
  route: string,
  opts: { session?: ReturnType<typeof makeSession> | null; rpc?: Record<string, () => unknown> } = {},
) {
  const fake: FakeSupabase = createFakeSupabase({
    session: opts.session ?? null,
    tables: { public_stores: [{ slug: 'marathon', name: 'Marathon' }] },
    rpc: opts.rpc ?? {},
  })
  holder.client = fake
  renderWithProviders(
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/recuperar" element={<ForgotPasswordPage />} />
      <Route path="/nueva-clave" element={<ResetPasswordPage />} />
      <Route path="/cuenta-confirmada" element={<AccountConfirmedPage />} />
    </Routes>,
    { route, liveSession: true },
  )
  return fake
}

beforeEach(() => {
  holder.client = null
  setDomainStore(null)
})
afterEach(() => setDomainStore(null))

describe('authEmailRedirect (puro)', () => {
  const plataforma = { origin: 'https://qas.ejemplo.app', host: 'qas.ejemplo.app' }
  const dominio = { origin: DOMINIO, host: 'www.marathon.pe' }

  it('en la plataforma, este mismo origen, como siempre', () => {
    expect(authEmailRedirect('/nueva-clave', '/s/marathon/account', plataforma, null, null)).toBe(
      'https://qas.ejemplo.app/nueva-clave?returnTo=%2Fs%2Fmarathon%2Faccount',
    )
  })

  it('en el dominio propio, la PLATAFORMA con ?tienda= y la vuelta interna', () => {
    expect(authEmailRedirect('/nueva-clave', '/account', dominio, 'marathon', 'https://plataforma.test')).toBe(
      'https://plataforma.test/nueva-clave?tienda=marathon&returnTo=%2Faccount',
    )
  })

  it('una vuelta externa no viaja', () => {
    expect(authEmailRedirect('/nueva-clave', '//evil.com', dominio, 'marathon', 'https://plataforma.test')).toBe(
      'https://plataforma.test/nueva-clave?tienda=marathon',
    )
  })

  it('en el dominio sin VITE_PLATFORM_URL no inventa destino: falla', () => {
    expect(() => authEmailRedirect('/nueva-clave', null, dominio, 'marathon', null)).toThrow(PlatformUrlMissingError)
  })

  it('storeParamOf solo acepta un slug', () => {
    expect(storeParamOf('?tienda=marathon')).toBe('marathon')
    expect(storeParamOf('?tienda=https://evil.com')).toBeNull()
    expect(storeParamOf('?tienda=MAL..slug')).toBeNull()
    expect(storeParamOf('')).toBeNull()
  })

  it('domainLoginUrl: login del dominio con aviso y vuelta interna; nunca una vuelta externa', () => {
    expect(domainLoginUrl(DOMINIO, NOTICE_PASSWORD, '/account')).toBe(
      `${DOMINIO}/login?clave=actualizada&from=%2Faccount`,
    )
    expect(domainLoginUrl(DOMINIO, NOTICE_PASSWORD, '//evil.com')).toBe(`${DOMINIO}/login?clave=actualizada`)
  })
})

describe('pedir el correo desde el dominio propio', () => {
  it('recuperar: el enlace vuelve a la plataforma, no al dominio del comercio', async () => {
    setDomainStore('marathon')
    const user = userEvent.setup()
    const fake = pintar('/recuperar?from=%2Faccount')
    await user.type(await screen.findByLabelText('Correo corporativo'), 'ana@correo.test')
    await user.click(screen.getByRole('button', { name: 'Enviar enlace' }))
    await waitFor(() => expect(fake.state.resetRequests).toHaveLength(1))
    expect(fake.state.resetRequests[0]?.options).toEqual({
      redirectTo: 'https://plataforma.test/nueva-clave?tienda=marathon&returnTo=%2Faccount',
    })
  })
})

describe('terminar en la plataforma con ?tienda=', () => {
  async function fijar(route: string, rpc: Record<string, () => unknown>) {
    const user = userEvent.setup()
    const fake = pintar(route, { session: makeSession({ withTenantClaims: false }), rpc })
    await user.type(await screen.findByLabelText('Contraseña nueva'), 'clave-nueva-123')
    await user.type(screen.getByLabelText('Repite la contraseña'), 'clave-nueva-123')
    await user.click(screen.getByRole('button', { name: 'Guardar contraseña' }))
    return fake
  }

  it('cliente de la tienda con dominio conectado: «Volver a Marathon» al login del dominio, y cierra la sesión aquí', async () => {
    const fake = await fijar('/nueva-clave?tienda=marathon&returnTo=%2Faccount', {
      store_public_origin: () => DOMINIO,
      store_return_origin_for_me: () => DOMINIO,
    })
    const volver = await screen.findByRole('link', { name: 'Volver a Marathon' })
    expect(volver).toHaveAttribute('href', `${DOMINIO}/login?clave=actualizada&from=%2Faccount`)
    expect(screen.getByText(/Entra en www\.marathon\.pe/)).toBeInTheDocument()
    expect(fake.state.session).toBeNull()
  })

  it('la tienda tiene dominio pero la cuenta NO es cliente: no se ofrece la tienda', async () => {
    await fijar('/nueva-clave?tienda=marathon', {
      store_public_origin: () => DOMINIO,
      store_return_origin_for_me: () => null,
    })
    expect(await screen.findByText('Ya puedes entrar con tu correo y la contraseña nueva.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Volver a/ })).not.toBeInTheDocument()
  })

  it('un origen que no coincide con el dominio público de la tienda no se usa', async () => {
    await fijar('/nueva-clave?tienda=marathon', {
      store_public_origin: () => DOMINIO,
      store_return_origin_for_me: () => 'https://evil.com',
    })
    expect(await screen.findByText('Ya puedes entrar con tu correo y la contraseña nueva.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Volver a/ })).not.toBeInTheDocument()
  })

  it('tienda sin dominio conectado: vuelve a su login en la plataforma', async () => {
    await fijar('/nueva-clave?tienda=marathon', { store_public_origin: () => null })
    expect(await screen.findByRole('link', { name: 'Volver a Marathon' })).toHaveAttribute(
      'href',
      '/s/marathon/login?clave=actualizada',
    )
  })

  it('cuenta confirmada desde el dominio: vuelve a entrar en él', async () => {
    pintar('/cuenta-confirmada?tienda=marathon&returnTo=%2Faccount', {
      session: makeSession({ withTenantClaims: false }),
      rpc: { store_public_origin: () => DOMINIO },
    })
    expect(await screen.findByRole('link', { name: 'Volver a Marathon' })).toHaveAttribute(
      'href',
      `${DOMINIO}/login?cuenta=confirmada&from=%2Faccount`,
    )
  })
})

describe('de vuelta en el login del dominio', () => {
  it('avisa de la contraseña nueva', async () => {
    setDomainStore('marathon')
    pintar('/login?clave=actualizada&from=%2Faccount')
    expect(await screen.findByText('Tu contraseña se actualizó. Entra con la nueva.')).toBeInTheDocument()
  })

  it('avisa de la cuenta confirmada', async () => {
    setDomainStore('marathon')
    pintar('/login?cuenta=confirmada')
    expect(await screen.findByText('Tu cuenta está confirmada. Ya puedes entrar.')).toBeInTheDocument()
  })
})
