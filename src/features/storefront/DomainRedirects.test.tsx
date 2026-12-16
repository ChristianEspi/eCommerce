import { afterEach, describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import { Route, Routes, useLocation } from 'react-router-dom'
import type { RouteObject } from 'react-router-dom'
import { renderWithProviders } from '@/test/render'
import { domainRoutes } from '@/app/routes'
import { LegacyStoreRedirect, PlatformRedirect } from './DomainRedirects'
import { setDomainStore } from './storeHref'

afterEach(() => setDomainStore(null))

function Donde() {
  const { pathname, search, hash } = useLocation()
  return <p data-testid="donde">{`${pathname}${search}${hash}`}</p>
}

function enRuta(route: string) {
  return renderWithProviders(
    <Routes>
      <Route path="/s/:storeSlug/*" element={<LegacyStoreRedirect />} />
      <Route path="/admin/*" element={<PlatformRedirect />} />
      <Route path="*" element={<Donde />} />
    </Routes>,
    { route },
  )
}

describe('enlaces viejos en el dominio propio', () => {
  it('/s/<la del dominio>/... pasa a la URL limpia, con consulta y ancla', async () => {
    setDomainStore('miquimica')
    enRuta('/s/miquimica/account?x=1#pedidos')
    expect((await screen.findByTestId('donde')).textContent).toBe('/account?x=1#pedidos')
  })

  it('la portada vieja pasa a /', async () => {
    setDomainStore('miquimica')
    enRuta('/s/miquimica')
    expect((await screen.findByTestId('donde')).textContent).toBe('/')
  })
})

describe('/admin en el dominio propio', () => {
  it('sin URL de plataforma configurada, explica dónde está el panel y no lo sirve', async () => {
    setDomainStore('miquimica')
    enRuta('/admin/orders')
    expect(await screen.findByText('El panel de administración está en la plataforma')).toBeTruthy()
    expect(screen.queryByTestId('donde')).toBeNull()
  })
})

function paths(list: RouteObject[], prefix = ''): string[] {
  return list.flatMap((route) => {
    const base = route.path ? `${prefix}/${route.path}`.replace(/\/+/g, '/') : prefix || '/'
    const self = route.index ? [prefix || '/'] : [base]
    return route.children ? [...self, ...paths(route.children, base)] : self
  })
}

describe('rutas del dominio propio', () => {
  const all = paths(domainRoutes)

  it('la tienda cuelga de la raíz, sin /s/:slug', () => {
    expect(all).toEqual(expect.arrayContaining(['/', '/cart', '/checkout', '/account', '/product/:productSlug']))
  })

  it('el login de los compradores sigue en el dominio', () => {
    expect(all).toEqual(expect.arrayContaining(['/login', '/recuperar', '/nueva-clave']))
  })

  it('el panel no se monta: /admin, /app, /onboarding y /api solo redirigen', () => {
    for (const path of ['/admin', '/admin/*', '/app', '/app/*', '/onboarding', '/api', '/api/*']) {
      const route = domainRoutes.find((r) => r.path === path)
      expect(route?.element, path).toBeTruthy()
      expect(route?.children, path).toBeUndefined()
    }
    expect(domainRoutes.some((r) => !r.path && r.children)).toBe(false)
  })
})
