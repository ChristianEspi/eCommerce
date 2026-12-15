import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test/render'
import { createFakeSupabase, FunctionsHttpErrorLike, makeSession, STORE_A } from '@/test/supabaseMock'
import { dnsZone, domainPhase, isApexDomain, relativeHost } from './customDomain'

/**
 * Configuración › Dominio. La frontera (quién verifica, qué se reinicia) se
 * prueba en la base (`supabase/tests/custom-domain-verification.test.ts`) y la
 * lectura del DNS sin red (`domain-dns-verify.test.ts`). Aquí: que la guía diga
 * en qué paso está el comercio, que el navegador solo mande `store_id` y que
 * «verificado» no se confunda con «activo».
 */

const holder = vi.hoisted(() => ({ client: null as unknown }))

vi.mock('@/shared/lib/supabase', () => ({
  tryGetSupabaseClient: () => holder.client,
  getSupabaseClient: () => holder.client,
  tryGetStorefrontClient: () => holder.client,
  tryGetStorefrontRpcClient: () => holder.client,
  getStorefrontClient: () => holder.client,
}))

const { DomainSection } = await import('./DomainSection')

const TOKEN = '0123456789abcdef0123456789abcdef'

function overview(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    store_id: STORE_A,
    store_status: 'active',
    domain: 'www.mitienda.pe',
    entitled: true,
    status: 'none',
    verification_host: '_ebim-verify.www.mitienda.pe',
    token: null,
    verified_at: null,
    checked_at: null,
    check_result: null,
    dns_records: [],
    connected_at: null,
    ...over,
  }
}

function pintar(state: Record<string, unknown>, options: { verify?: () => unknown } = {}) {
  let current = overview(state)
  const fake = createFakeSupabase({
    session: makeSession(),
    rpc: {
      store_domain_overview: () => current,
      store_domain_claim: () => {
        current = { ...current, status: 'pending', token: TOKEN }
        return { value: TOKEN }
      },
    },
    functions: { 'domain-verify': options.verify ?? (() => ({ ...current, connection: [], throttled: false })) },
  })
  holder.client = fake
  renderWithProviders(<DomainSection storeId={STORE_A} canManage />, { session: fake.state.session })
  return fake
}

describe('reglas puras', () => {
  it('verificado sin conexión no es activo', () => {
    expect(domainPhase({ domain: null, status: 'none', connected_at: null })).toBe('no_domain')
    expect(domainPhase({ domain: 'a.pe', status: 'verified', connected_at: null })).toBe('verified')
    expect(domainPhase({ domain: 'a.pe', status: 'verified', connected_at: '2026-12-15' })).toBe('live')
    expect(domainPhase({ domain: 'a.pe', status: 'failed', connected_at: null })).toBe('failed')
  })

  it('el nombre que piden los paneles de DNS es relativo a la ZONA, no al dominio de la tienda', () => {
    // 2026-12-15 · Caso real: el administrador del DNS de ebim.pe necesitaba
    // `_ebim-verify.tienda1-test`, y la pantalla le decía solo `_ebim-verify`.
    expect(relativeHost('_ebim-verify.tienda1-test.ebim.pe', 'tienda1-test.ebim.pe')).toBe('_ebim-verify.tienda1-test')
    expect(relativeHost('_ebim-verify.www.mitienda.pe', 'www.mitienda.pe')).toBe('_ebim-verify.www')
    // El CNAME del sitio de un subdominio es ese subdominio, no la raíz (`@`).
    expect(relativeHost('www.mitienda.pe.', 'www.mitienda.pe')).toBe('www')
    // Dominio raíz de la zona: el TXT va directo y el sitio en `@`.
    expect(relativeHost('_ebim-verify.mitienda.pe', 'mitienda.pe')).toBe('_ebim-verify')
    expect(relativeHost('mitienda.pe', 'mitienda.pe')).toBe('@')
    // Segundo nivel de país: la zona es mitienda.com.pe.
    expect(relativeHost('_ebim-verify.tienda.mitienda.com.pe', 'tienda.mitienda.com.pe')).toBe('_ebim-verify.tienda')
    expect(relativeHost('_abc.otra.com', 'www.mitienda.pe')).toBe('_abc.otra.com')
    expect(dnsZone('tienda1-test.ebim.pe')).toBe('ebim.pe')
    expect(dnsZone('tienda.mitienda.gob.pe')).toBe('mitienda.gob.pe')
    expect(isApexDomain('mitienda.pe')).toBe(true)
    expect(isApexDomain('mitienda.com.pe')).toBe(true)
    expect(isApexDomain('www.mitienda.pe')).toBe(false)
  })
})

describe('Configuración › Dominio', () => {
  it('sin dominio: lo dice y manda a Tiendas', async () => {
    pintar({ domain: null, verification_host: null })
    expect(await screen.findByText('Sin dominio')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Agregar el dominio en Tiendas' })).toHaveAttribute('href', '/app/stores')
    expect(screen.queryByRole('button', { name: 'Generar registro' })).not.toBeInTheDocument()
  })

  it('genera el registro y lo enseña listo para copiar', async () => {
    const user = userEvent.setup()
    const fake = pintar({})
    await user.click(await screen.findByRole('button', { name: 'Generar registro' }))
    expect(await screen.findByText(TOKEN)).toBeInTheDocument()
    expect(screen.getByText('_ebim-verify.www')).toBeInTheDocument()
    expect(fake.state.rpcCalls.find((c) => c.name === 'store_domain_claim')?.args).toEqual({ p_store_id: STORE_A })
  })

  it('verificar manda SOLO la tienda y dice por qué falló', async () => {
    const user = userEvent.setup()
    const fake = pintar(
      { status: 'pending', token: TOKEN },
      {
        verify: () => ({
          ...overview({ status: 'failed', token: TOKEN, check_result: 'txt_mismatch', checked_at: '2026-12-15T10:00:00Z' }),
          connection: [],
          throttled: false,
        }),
      },
    )
    await user.click(await screen.findByRole('button', { name: 'Verificar ahora' }))
    expect(await screen.findByText(/su valor no es el código de arriba/)).toBeInTheDocument()
    expect(screen.getByText('No verificado')).toBeInTheDocument()
    expect(fake.state.invocations).toEqual([{ name: 'domain-verify', body: { store_id: STORE_A } }])
  })

  it('un error del servidor se traduce, no se enseña el código', async () => {
    const user = userEvent.setup()
    pintar(
      { status: 'pending', token: TOKEN },
      { verify: () => { throw new FunctionsHttpErrorLike(409, 'DOMINIO_VERIFICACION_OBSOLETA') } },
    )
    await user.click(await screen.findByRole('button', { name: 'Verificar ahora' }))
    expect(await screen.findByText(/El dominio cambió mientras lo comprobábamos/)).toBeInTheDocument()
  })

  it('verificado: pide conectar y enseña los registros del hosting', async () => {
    pintar({
      status: 'verified',
      token: TOKEN,
      verified_at: '2026-12-15T10:00:00Z',
      dns_records: [{ type: 'CNAME', host: 'www.mitienda.pe', value: 'd111.cloudfront.net', purpose: 'site' }],
    })
    expect(await screen.findByText('Verificado · falta conectar')).toBeInTheDocument()
    expect(screen.getByText('d111.cloudfront.net')).toBeInTheDocument()
    expect(screen.getByText('Apunta el dominio a la tienda')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Verificar ahora' })).not.toBeInTheDocument()
  })

  it('activo: enlaza a la dirección propia', async () => {
    pintar({ status: 'verified', token: TOKEN, verified_at: '2026-12-15T10:00:00Z', connected_at: '2026-12-15T12:00:00Z' })
    expect(await screen.findByText('Activo')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'https://www.mitienda.pe' })).toHaveAttribute('href', 'https://www.mitienda.pe')
  })

  it('avisa de lo que impide abrir: raíz sin www y tienda inactiva', async () => {
    pintar({ domain: 'mitienda.pe', verification_host: '_ebim-verify.mitienda.pe', store_status: 'draft' })
    expect(await screen.findByText(/Es un dominio raíz/)).toBeInTheDocument()
    expect(screen.getByText(/La tienda no está activa/)).toBeInTheDocument()
  })

  it('espera a que la consulta responda antes de pintar', async () => {
    pintar({})
    await waitFor(() => expect(screen.getByText('Por verificar')).toBeInTheDocument())
  })
})
