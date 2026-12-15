// @vitest-environment node
/**
 * Verificación DNS del dominio propio, sin red: cómo se leen las respuestas de
 * los resolutores DNS-sobre-HTTPS y qué resultado sale en cada caso.
 */
import { describe, expect, it } from 'vitest'
import {
  checkConnectionRecords,
  checkVerificationTxt,
  isValidDomain,
  parseConnectionRecords,
  txtMatchesToken,
  txtValue,
  type DohResolver,
  type Fetcher,
} from '../functions/_shared/domains/dnsVerify.ts'

const TOKEN = '0123456789abcdef0123456789abcdef'

const R1: DohResolver = { name: 'r1', url: (h, t) => `https://r1/?name=${h}&type=${t}` }
const R2: DohResolver = { name: 'r2', url: (h, t) => `https://r2/?name=${h}&type=${t}` }

type Reply = { status?: number; json?: unknown; throws?: boolean }

/** Un `fetch` falso: por resolutor, qué responde. Guarda qué se preguntó. */
function fakeFetch(replies: Record<string, Reply>): Fetcher & { asked: string[] } {
  const asked: string[] = []
  const fn = (async (input: string) => {
    asked.push(input)
    const key = Object.keys(replies).find((k) => input.startsWith(k))
    const reply: Reply = (key ? replies[key] : undefined) ?? { throws: true }
    if (reply.throws) throw new TypeError('network')
    return new Response(JSON.stringify(reply.json ?? {}), { status: reply.status ?? 200 })
  }) as Fetcher & { asked: string[] }
  fn.asked = asked
  return fn
}

const txt = (...data: string[]) => ({ Status: 0, Answer: data.map((d) => ({ type: 16, data: d })) })

describe('lectura del TXT', () => {
  it('quita comillas y une los trozos de un TXT largo', () => {
    expect(txtValue('"abc"')).toBe('abc')
    expect(txtValue('"abc" "def"')).toBe('abcdef')
    expect(txtValue('sin-comillas')).toBe('sin-comillas')
  })

  it('acepta el token solo o con prefijo, sin importar mayúsculas', () => {
    expect(txtMatchesToken(TOKEN, TOKEN)).toBe(true)
    expect(txtMatchesToken(`ebim-verify=${TOKEN.toUpperCase()}`, TOKEN)).toBe(true)
    expect(txtMatchesToken(`otra-cosa=${TOKEN}`, TOKEN)).toBe(false)
  })

  it('solo pregunta por nombres de dominio válidos', () => {
    expect(isValidDomain('tienda.midominio.com')).toBe(true)
    expect(isValidDomain('localhost')).toBe(false)
    expect(isValidDomain('a..b.com')).toBe(false)
    expect(isValidDomain('evil.com/path')).toBe(false)
  })
})

describe('checkVerificationTxt', () => {
  it('ok cuando el token está publicado en _ebim-verify', async () => {
    const f = fakeFetch({ 'https://r1': { json: txt('"v=spf1 -all"', `"${TOKEN}"`) } })
    expect(await checkVerificationTxt(f, 'tienda.pe', TOKEN, [R1, R2])).toBe('ok')
    expect(f.asked[0]).toContain('name=_ebim-verify.tienda.pe&type=TXT')
  })

  it('txt_mismatch cuando hay TXT pero con otro valor', async () => {
    const f = fakeFetch({ 'https://r1': { json: txt('"otro-token"') } })
    expect(await checkVerificationTxt(f, 'tienda.pe', TOKEN, [R1])).toBe('txt_mismatch')
  })

  it('txt_missing cuando el nombre no existe o no tiene TXT', async () => {
    expect(await checkVerificationTxt(fakeFetch({ 'https://r1': { json: { Status: 3 } } }), 'tienda.pe', TOKEN, [R1]))
      .toBe('txt_missing')
    expect(await checkVerificationTxt(fakeFetch({ 'https://r1': { json: { Status: 0 } } }), 'tienda.pe', TOKEN, [R1]))
      .toBe('txt_missing')
  })

  it('si el primer resolutor falla, pregunta al segundo', async () => {
    const f = fakeFetch({ 'https://r1': { throws: true }, 'https://r2': { json: txt(`"${TOKEN}"`) } })
    expect(await checkVerificationTxt(f, 'tienda.pe', TOKEN, [R1, R2])).toBe('ok')
    expect(f.asked).toHaveLength(2)
  })

  it('dns_unavailable (y no txt_missing) cuando nadie responde', async () => {
    const f = fakeFetch({ 'https://r1': { status: 503 }, 'https://r2': { json: { Status: 2 } } })
    expect(await checkVerificationTxt(f, 'tienda.pe', TOKEN, [R1, R2])).toBe('dns_unavailable')
  })
})

describe('registros de conexión', () => {
  it('compara solo los CNAME y no confía en la forma de lo guardado', async () => {
    const records = parseConnectionRecords([
      { type: 'CNAME', host: 'www.tienda.pe', value: 'd111.cloudfront.net.' },
      { type: 'CNAME', host: '_abc.tienda.pe', value: '_xyz.acm-validations.aws' },
      { type: 'A', host: 'tienda.pe', value: '1.2.3.4' },
      { type: 'CNAME', host: 3 },
      'basura',
    ])
    expect(records).toHaveLength(3)

    const f = (async (input: string) => {
      const body = input.includes('name=www.tienda.pe')
        ? { Status: 0, Answer: [{ type: 5, data: 'D111.cloudfront.net.' }] }
        : { Status: 3 }
      return new Response(JSON.stringify(body))
    }) as Fetcher
    const result = await checkConnectionRecords(f, records, [R1])
    expect(result.map((r) => r.status)).toEqual(['ok', 'missing', 'unknown'])
  })
})
