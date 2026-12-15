// @vitest-environment node
/**
 * El generador de códigos de la prueba E2E del MFA, contra los vectores de la
 * RFC 6238 (apéndice B, SHA-1, clave ASCII «12345678901234567890»). Si estos
 * cuadran, el código coincide con el de cualquier app autenticadora.
 */
import { describe, expect, it } from 'vitest'
import { base32Decode, totp, totpFromSecret } from './totp'

const RFC_KEY = Buffer.from('12345678901234567890', 'ascii')
// La misma clave en base32, como la muestra una pantalla de alta.
const RFC_BASE32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'

describe('TOTP (RFC 6238)', () => {
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ])('T=%i → %s (8 dígitos)', (seconds, expected) => {
    expect(totp(RFC_KEY, seconds, 8)).toBe(expected)
  })

  it('con 6 dígitos, que es lo que usan las apps, son los últimos 6', () => {
    expect(totp(RFC_KEY, 59)).toBe('287082')
    expect(totpFromSecret(RFC_BASE32, 1234567890)).toBe('005924')
  })

  it('lee la clave base32 con espacios, guiones o minúsculas', () => {
    expect(base32Decode('gezd gnbv-gy3t qojq gezd gnbv gy3t qojq')).toEqual(RFC_KEY)
    expect(() => base32Decode('ABC1')).toThrow(/base32/)
  })
})
