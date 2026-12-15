// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { DOMAIN_RE, parseRecord, withAllowedUrl, withoutAllowedUrl } from './dominio-propio.mjs'

describe('dominio-propio (operador)', () => {
  it('lee registros TIPO:host:valor[:propósito]', () => {
    expect(parseRecord('cname:WWW.Cliente.pe:d111.cloudfront.net:site')).toEqual({
      type: 'CNAME', host: 'www.cliente.pe', value: 'd111.cloudfront.net', purpose: 'site',
    })
    expect(parseRecord('A:cliente.pe:1.2.3.4')).toEqual({ type: 'A', host: 'cliente.pe', value: '1.2.3.4' })
  })

  it('rechaza tipos, propósitos y formas desconocidas', () => {
    expect(() => parseRecord('MX:cliente.pe:mail')).toThrow(/Registro inválido/)
    expect(() => parseRecord('CNAME:www.cliente.pe')).toThrow(/Registro inválido/)
    expect(() => parseRecord('CNAME:a:b:otro')).toThrow(/Propósito inválido/)
  })

  it('agrega la URL de Auth una sola vez', () => {
    expect(withAllowedUrl('', 'www.cliente.pe')).toBe('https://www.cliente.pe/**')
    expect(withAllowedUrl('https://app.test/**', 'www.cliente.pe')).toBe('https://app.test/**,https://www.cliente.pe/**')
    expect(withAllowedUrl('https://www.cliente.pe/**', 'www.cliente.pe')).toBe('https://www.cliente.pe/**')
  })

  it('quita la URL de Auth del dominio sin tocar las demás', () => {
    expect(withoutAllowedUrl('https://app.test/**,https://www.cliente.pe/**', 'www.cliente.pe')).toBe('https://app.test/**')
    expect(withoutAllowedUrl('https://app.test/**', 'www.cliente.pe')).toBe('https://app.test/**')
    expect(withoutAllowedUrl('', 'www.cliente.pe')).toBe('')
  })

  it('conectar ya no agrega el dominio del comercio a las URL de Auth (QA-01)', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('./dominio-propio.mjs', import.meta.url), 'utf8')
    const conectar = src.slice(src.indexOf("case 'conectar'"), src.indexOf("case 'desconectar'"))
    expect(conectar).not.toMatch(/withAllowedUrl|uri_allow_list/)
  })

  it('valida el dominio con la misma regla que la base', () => {
    expect(DOMAIN_RE.test('www.cliente.pe')).toBe(true)
    expect(DOMAIN_RE.test("x'; drop table stores; --")).toBe(false)
  })
})
