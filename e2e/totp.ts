import { createHmac } from 'node:crypto'

/**
 * Código TOTP (RFC 6238) para las pruebas E2E del MFA (MFA-12).
 *
 * Es lo mismo que calcula Google o Microsoft Authenticator a partir de la clave
 * que muestra la pantalla de alta: HMAC-SHA1 sobre el número de intervalos de
 * 30 s, truncado a 6 dígitos. Se prueba contra los vectores de la RFC en
 * `scripts/totp.test.mjs` para no depender de una librería más.
 */

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function base32Decode(secret: string): Buffer {
  const clean = secret.replace(/[\s=-]/g, '').toUpperCase()
  let bits = ''
  for (const char of clean) {
    const value = BASE32.indexOf(char)
    if (value < 0) throw new Error(`Clave TOTP inválida: «${char}» no es base32`)
    bits += value.toString(2).padStart(5, '0')
  }
  const bytes: number[] = []
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(Number.parseInt(bits.slice(i, i + 8), 2))
  return Buffer.from(bytes)
}

export function totp(key: Buffer, unixSeconds: number = Date.now() / 1000, digits = 6, step = 30): string {
  const counter = Math.floor(unixSeconds / step)
  const message = Buffer.alloc(8)
  message.writeBigUInt64BE(BigInt(counter))
  const hmac = createHmac('sha1', key).update(message).digest()
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f
  const binary =
    (((hmac[offset] ?? 0) & 0x7f) << 24) |
    (((hmac[offset + 1] ?? 0) & 0xff) << 16) |
    (((hmac[offset + 2] ?? 0) & 0xff) << 8) |
    ((hmac[offset + 3] ?? 0) & 0xff)
  return String(binary % 10 ** digits).padStart(digits, '0')
}

/** Código actual para una clave base32 (la que la pantalla muestra junto al QR). */
export function totpFromSecret(secret: string, unixSeconds?: number): string {
  return totp(base32Decode(secret), unixSeconds)
}
