import { describe, expect, it } from 'vitest'
import { liveDomainPath } from '@/shared/seo/canonical-origin'
import { NO_REDIRECT_PARAM, redirectTarget } from './liveDomain'

/** DOM-08 · Cuándo la vitrina lleva al visitante al dominio propio de la tienda. */
const plataforma = (path = '/s/miquimica/product/jarabe', search = '', hash = '') => ({
  origin: 'https://qas.d1bk7wlkgx9eqm.amplifyapp.com',
  pathname: path,
  search,
  hash,
})
const DOMINIO = 'https://tienda1-test.ebim.pe'

describe('redirectTarget', () => {
  it('desde la URL de la plataforma, a la MISMA página en el dominio, con su búsqueda y ancla', () => {
    expect(redirectTarget(DOMINIO, plataforma('/s/miquimica/catalog', '?q=jarabe', '#filtros'), false)).toBe(
      'https://tienda1-test.ebim.pe/catalog?q=jarabe#filtros',
    )
  })

  it('sin dominio conectado, ya en el dominio, en la vista previa o con ?sin_redireccion=1: no redirige', () => {
    expect(redirectTarget(null, plataforma(), false)).toBeNull()
    expect(redirectTarget(DOMINIO, { ...plataforma(), origin: DOMINIO }, false)).toBeNull()
    expect(redirectTarget(DOMINIO, plataforma(), true)).toBeNull()
    expect(redirectTarget(DOMINIO, plataforma('/s/miquimica', `?${NO_REDIRECT_PARAM}=1`), false)).toBeNull()
  })
})

describe('liveDomainPath (la tienda ES el sitio en su dominio)', () => {
  it('quita el prefijo /s/<slug>; la portada es /', () => {
    expect(liveDomainPath('/s/miquimica')).toBe('/')
    expect(liveDomainPath('/s/miquimica/')).toBe('/')
    expect(liveDomainPath('/s/miquimica/cart')).toBe('/cart')
    expect(liveDomainPath('/s/miquimica/p/envios')).toBe('/p/envios')
  })
  it('una ruta ya limpia queda igual', () => {
    expect(liveDomainPath('/')).toBe('/')
    expect(liveDomainPath('/cart')).toBe('/cart')
  })
  it('desde la portada en la plataforma, a la raíz del dominio', () => {
    expect(redirectTarget(DOMINIO, plataforma('/s/miquimica', '', ''), false)).toBe('https://tienda1-test.ebim.pe/')
  })
})
