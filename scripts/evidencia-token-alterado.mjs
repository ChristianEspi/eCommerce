// Prueba: un token con la firma (o el payload) alterado recibe 401 en QAS.
// Uso: node scripts/evidencia-token-alterado.mjs <ruta .env del ambiente> <correo de un usuario de prueba>
// Solo lectura salvo la sesión del usuario de prueba, que se abre y se cierra. Ningún token se imprime:
// solo su huella sha256 (12 caracteres). Para PRD: .env con la URL, la clave publicable y la secreta de PRD.
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const [envPath, email] = process.argv.slice(2)
const E = Object.fromEntries(
  readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^"|"$/g, '')]),
)
const URL_ = E.VITE_SUPABASE_URL
const PUB = E.VITE_SUPABASE_PUBLISHABLE_KEY
const SECRET = E.SUPABASE_SECRET_KEY

async function j(res) {
  const t = await res.text()
  try { return JSON.parse(t) } catch { return t }
}

// 1) Sesión real del usuario de prueba (magic link generado y verificado en servidor).
const link = await fetch(`${URL_}/auth/v1/admin/generate_link`, {
  method: 'POST',
  headers: { apikey: SECRET, Authorization: `Bearer ${SECRET}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ type: 'magiclink', email }),
})
const linkBody = await j(link)
if (!link.ok) throw new Error(`generate_link ${link.status} ${JSON.stringify(linkBody)}`)
const hashed = linkBody.hashed_token ?? linkBody.properties?.hashed_token
const ver = await fetch(`${URL_}/auth/v1/verify`, {
  method: 'POST',
  headers: { apikey: PUB, 'Content-Type': 'application/json' },
  body: JSON.stringify({ type: 'magiclink', token_hash: hashed }),
})
const session = await j(ver)
if (!ver.ok || !session.access_token) throw new Error(`verify ${ver.status} ${JSON.stringify(session).slice(0, 200)}`)
const valid = session.access_token

const [h, p, s] = valid.split('.')
const header = JSON.parse(Buffer.from(h, 'base64url').toString())
const payload = JSON.parse(Buffer.from(p, 'base64url').toString())

// Firma alterada: se cambia un carácter del MEDIO de la firma (el último puede
// tener bits de relleno y decodificar igual).
const mid = Math.floor(s.length / 2)
const flipped = s[mid] === 'A' ? 'B' : 'A'
const badSig = `${h}.${p}.${s.slice(0, mid)}${flipped}${s.slice(mid + 1)}`
// Payload alterado: misma firma, otro `sub` (lo que haría alguien suplantando).
const forgedPayload = Buffer.from(JSON.stringify({ ...payload, sub: '00000000-0000-0000-0000-000000000001' })).toString('base64url')
const badPayload = `${h}.${forgedPayload}.${s}`
// Firma de otra clave: alg none (sin firma).
const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
const algNone = `${noneHeader}.${p}.`

const fp = (t) => createHash('sha256').update(t).digest('hex').slice(0, 12)

const cases = [
  ['token válido (control)', valid],
  ['firma alterada (1 carácter)', badSig],
  ['payload alterado (otro sub), firma original', badPayload],
  ['alg=none sin firma', algNone],
  ['sin token', null],
]
const targets = [
  { fn: 'bootstrap-tenant', method: 'POST', body: '{}', gateway: 'verify_jwt=false (solo verify.ts)' },
  { fn: 'platform-context', method: 'POST', body: '{}', gateway: 'verify_jwt=true + verify.ts' },
  { fn: 'catalog-product', method: 'POST', body: '{}', gateway: 'verify_jwt=true + verify.ts' },
]

console.log(`Fecha: ${new Date().toISOString()}`)
console.log(`Proyecto: ${new URL(URL_).host}`)
console.log(`Usuario de prueba: ${email} (sub ${payload.sub})`)
console.log(`Token válido: alg ${header.alg}, kid ${header.kid ?? '-'}, iss ${payload.iss}, huella sha256 ${fp(valid)}`)
console.log(`Firma alterada: huella ${fp(badSig)} · payload alterado: huella ${fp(badPayload)}`)
console.log('')
console.log('| Función | Protección | Caso | HTTP | Respuesta (recortada) |')
console.log('|---|---|---|---|---|')
for (const t of targets) {
  for (const [name, tok] of cases) {
    // Nunca se manda el token válido a bootstrap-tenant: con él la función
    // intentaría dar de alta un espacio. Su control va en platform-context.
    if (t.fn === 'bootstrap-tenant' && tok === valid) continue
    const headers = { apikey: PUB, 'Content-Type': 'application/json', Origin: E.EVIDENCIA_ORIGIN || 'https://qas.d1bk7wlkgx9eqm.amplifyapp.com' }
    if (tok) headers.Authorization = `Bearer ${tok}`
    const res = await fetch(`${URL_}/functions/v1/${t.fn}`, { method: t.method, headers, body: t.body ?? undefined })
    const b = await j(res)
    const txt = (typeof b === 'string' ? b : JSON.stringify(b)).replace(/\|/g, '/').slice(0, 110)
    console.log(`| ${t.fn} | ${t.gateway} | ${name} | **${res.status}** | \`${txt}\` |`)
  }
}

// Cierra la sesión creada para la prueba.
await fetch(`${URL_}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: PUB, Authorization: `Bearer ${valid}` } })
