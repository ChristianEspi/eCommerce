import { afterEach, describe, expect, it } from 'vitest'
import { storefrontSlugOf } from '@/features/auth/returnTo'
import { isMeasurablePath } from './pixels'
import {
  platformPathFor,
  platformUrl,
  setDomainStore,
  storeHref,
  storeRelativePath,
  storeSlugOfPath,
} from './storeHref'

afterEach(() => setDomainStore(null))

describe('storeHref', () => {
  it('en la plataforma, siempre /s/:slug', () => {
    expect(storeHref('miquimica')).toBe('/s/miquimica')
    expect(storeHref('miquimica', '/cart')).toBe('/s/miquimica/cart')
    expect(storeHref('miquimica', '?ver=todo')).toBe('/s/miquimica?ver=todo')
  })

  it('en el dominio de esa tienda, sin prefijo y nunca vacío ni con //', () => {
    setDomainStore('miquimica')
    expect(storeHref('miquimica')).toBe('/')
    expect(storeHref('miquimica', '/cart')).toBe('/cart')
    expect(storeHref('miquimica', '?ver=todo')).toBe('/?ver=todo')
    expect(storeHref('miquimica', '#marcas')).toBe('/#marcas')
    expect(storeHref('miquimica', '/product/jabon')).not.toMatch(/^\/\//)
  })

  it('otra tienda en el dominio de un comercio sigue con su prefijo', () => {
    setDomainStore('miquimica')
    expect(storeHref('ferromax', '/cart')).toBe('/s/ferromax/cart')
  })
})

describe('qué ruta es de la vitrina', () => {
  it('en la plataforma, solo /s/:slug', () => {
    expect(storeSlugOfPath('/s/miquimica/cart')).toBe('miquimica')
    expect(storeSlugOfPath('/cart')).toBeNull()
    expect(storefrontSlugOf('/account')).toBeNull()
  })

  it('en el dominio propio, cualquier ruta salvo las de la plataforma', () => {
    setDomainStore('miquimica')
    expect(storeSlugOfPath('/')).toBe('miquimica')
    expect(storefrontSlugOf('/account#pedidos')).toBe('miquimica')
    for (const path of ['/login', '/recuperar', '/nueva-clave', '/app', '/admin/orders', '/onboarding', '/api']) {
      expect(storeSlugOfPath(path)).toBeNull()
    }
  })

  it('un destino externo nunca cuenta como de la tienda', () => {
    setDomainStore('miquimica')
    expect(storefrontSlugOf('//otro.com/cart')).toBeNull()
  })

  it('la ruta relativa a la tienda es la misma con o sin prefijo', () => {
    expect(storeRelativePath('/s/miquimica/cart')).toBe('/cart')
    setDomainStore('miquimica')
    expect(storeRelativePath('/cart')).toBe('/cart')
    expect(storeRelativePath('/')).toBe('')
  })

  it('los píxeles miden las mismas páginas en el dominio propio', () => {
    expect(isMeasurablePath('/s/miquimica/cart')).toBe(true)
    expect(isMeasurablePath('/cart')).toBe(false)
    setDomainStore('miquimica')
    expect(isMeasurablePath('/')).toBe(true)
    expect(isMeasurablePath('/product/jabon')).toBe(true)
    expect(isMeasurablePath('/account')).toBe(false)
    expect(isMeasurablePath('/order/123')).toBe(false)
  })
})

describe('panel en la plataforma', () => {
  it('solo https (o localhost), y nunca el host actual', () => {
    expect(platformUrl('https://qas.example.com/x', 'tienda.cliente.pe')).toBe('https://qas.example.com')
    expect(platformUrl('http://qas.example.com', 'tienda.cliente.pe')).toBeNull()
    expect(platformUrl('http://localhost:5173', 'tienda.cliente.pe')).toBe('http://localhost:5173')
    expect(platformUrl('https://tienda.cliente.pe', 'tienda.cliente.pe')).toBeNull()
    expect(platformUrl('', 'tienda.cliente.pe')).toBeNull()
    expect(platformUrl('no es url', 'tienda.cliente.pe')).toBeNull()
  })

  it('/admin es /app; lo demás conserva la ruta', () => {
    expect(platformPathFor('/admin')).toBe('/app')
    expect(platformPathFor('/admin/orders')).toBe('/app/orders')
    expect(platformPathFor('/administrar')).toBe('/administrar')
    expect(platformPathFor('/app/products')).toBe('/app/products')
  })
})
