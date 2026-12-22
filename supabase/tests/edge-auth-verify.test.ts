// @vitest-environment node
/**
 * EBIM-STD-DB-001 · D-18, D-19 y D-20, comprobados leyendo el código del borde.
 *
 *  - D-20: ninguna Edge Function lee claims de un token sin verificar su firma.
 *    `decodeClaims` solo lo llama `_runtime/verify.ts`, después de
 *    `auth.getUser()`; las funciones usan `requireVerifiedTenantContext` o
 *    `verifyHubToken`.
 *  - D-18: cada `verify_jwt = false` de `config.toml` lleva su comentario
 *    justo encima, que dice qué la autentica en lugar del gateway.
 *  - D-19: el `*` de CORS solo lo pide el código (`PUBLIC_ORIGINS`) y solo en
 *    las funciones públicas listadas aquí.
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative, sep } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const FUNCTIONS = join(ROOT, 'supabase', 'functions')
const leer = (ruta: string) => readFileSync(ruta, 'utf8')
const rel = (ruta: string) => relative(FUNCTIONS, ruta).split(sep).join('/')

function archivosTs(dir: string): string[] {
  return readdirSync(dir).flatMap((nombre) => {
    const ruta = join(dir, nombre)
    if (statSync(ruta).isDirectory()) return archivosTs(ruta)
    return nombre.endsWith('.ts') && !nombre.endsWith('.test.ts') ? [ruta] : []
  })
}

const TODOS = archivosTs(FUNCTIONS)
const ENTRADAS = readdirSync(FUNCTIONS)
  .filter((dir) => !dir.startsWith('_'))
  .map((dir) => join(FUNCTIONS, dir, 'index.ts'))
  .filter((ruta) => existsSync(ruta))

/** Únicas funciones que responden `*`: contenido público sin sesión. */
const PUBLICAS_CORS = new Set(['storefront-seo/index.ts'])

describe('D-20 · el token se verifica antes de leer el tenant', () => {
  it('decodeClaims solo se usa dentro de _runtime/verify.ts', () => {
    const usos = TODOS.filter((ruta) => !rel(ruta).startsWith('_shared/auth.ts'))
      .filter((ruta) => /\bdecodeClaims\s*\(/.test(leer(ruta)))
      .map(rel)
    expect(usos).toEqual(['_runtime/verify.ts'])
  })

  it('no existe un atajo sin verificar (requireTenantContext)', () => {
    const usos = TODOS.filter((ruta) => /\brequireTenantContext\b/.test(leer(ruta))).map(rel)
    expect(usos).toEqual([])
  })

  it('verifyHubToken valida con auth.getUser y compara el sub', () => {
    const src = leer(join(FUNCTIONS, '_runtime', 'verify.ts'))
    expect(src).toMatch(/auth\.getUser\(token\)/)
    expect(src).toMatch(/claims\.sub !== data\.user\.id/)
    expect(src).toMatch(/export async function requireVerifiedTenantContext/)
  })

  it.each(ENTRADAS.map(rel))('%s: si arma contexto de tenant, lo arma verificado', (archivo) => {
    const src = leer(join(FUNCTIONS, archivo))
    if (!/\btenantContext\s*\(|requireVerifiedTenantContext/.test(src)) return
    expect(src).toMatch(/await (requireVerifiedTenantContext|verifyHubToken)\(request(, \{[^}]*\})?\)/)
  })
})

/**
 * Funciones que arman contexto de tenant SIN exigir MFA, con su motivo. Añadir
 * una aquí es una decisión de seguridad: va en un PR con la justificación.
 */
const SIN_MFA: Record<string, string> = {
  'platform-context/index.ts':
    'solo re-sincroniza entitlements desde el hub y no devuelve datos del tenant; el front la llama antes del reto',
}

describe('MFA en el borde (estándar EBIM, 2026-12-15)', () => {
  it('requireVerifiedTenantContext exige MFA salvo { mfa: false }', () => {
    const src = leer(join(FUNCTIONS, '_runtime', 'verify.ts'))
    expect(src).toMatch(/if \(options\.mfa !== false\) await requireMfa\(request\)/)
    expect(src).toMatch(/rpc\('my_mfa_status'\)/)
  })

  it('{ mfa: false } solo en las funciones listadas y justificadas', () => {
    const usan = ENTRADAS.filter((ruta) => /mfa:\s*false/.test(leer(ruta))).map(rel)
    expect(usan.sort()).toEqual(Object.keys(SIN_MFA).sort())
  })

  it.each(ENTRADAS.map(rel))('%s: si verifica el token a mano y usa service_role, exige MFA', (archivo) => {
    const src = leer(join(FUNCTIONS, archivo))
    if (!/await verifyHubToken\(request\)/.test(src) || !/\bserviceClient\(/.test(src)) return
    expect(src).toMatch(/await requireMfa\(request\)/)
  })
})

describe('D-18 · verify_jwt = false siempre justificado', () => {
  const toml = leer(join(ROOT, 'supabase', 'config.toml')).replace(/\r\n/g, '\n')
  const lineas = toml.split('\n')
  const abiertas = lineas
    .map((linea, i) => ({ linea, i }))
    .filter(({ linea, i }) => /^\[functions\.[^\]]+\]$/.test(linea) && /^verify_jwt\s*=\s*false/.test(lineas[i + 1] ?? ''))

  it('hay funciones con verify_jwt = false que revisar', () => {
    expect(abiertas.length).toBeGreaterThan(0)
  })

  it.each(abiertas.map(({ linea, i }) => [linea, i] as const))('%s lleva su caso D-18 justo encima', (_, i) => {
    expect(lineas[i - 1] ?? '').toMatch(/^# D-18 · (webhook firmado|valida sesion propia|contenido publico): \S/)
  })

  // Qué verificación tiene que estar en el código de cada función abierta. Una
  // función nueva con `verify_jwt = false` no pasa hasta que se añade aquí.
  const CLAVE_SERVIDOR = /timingSafeEqual\(request\.headers\.get\(/
  const VERIFICA: Record<string, { archivos: string[]; patrones: RegExp[] }> = {
    'bootstrap-tenant': {
      archivos: ['bootstrap-tenant/index.ts'],
      patrones: [/requireProvisioningKey\(request/, /await verifyHubToken\(request\)/],
    },
    'platform-provisioning': { archivos: ['platform-provisioning/index.ts'], patrones: [/importMasterAdminPublicKey\(/] },
    api: { archivos: ['api/index.ts'], patrones: [/'api_authenticate'/] },
    'payments-webhook': { archivos: ['payments-webhook/index.ts'], patrones: [/x-ebim-signature/] },
    'fulfillment-webhook': { archivos: ['fulfillment-webhook/index.ts'], patrones: [/x-ebim-signature/] },
    'auth-email-hook': { archivos: ['auth-email-hook/index.ts'], patrones: [/await verifyAuthHookSignature\(/] },
    'weekly-forecast': {
      archivos: ['weekly-forecast/index.ts', '_shared/weeklyForecastJob.ts'],
      patrones: [/x-ebim-forecast-key/],
    },
    'notifications-dispatch': { archivos: ['notifications-dispatch/index.ts'], patrones: [CLAVE_SERVIDOR] },
    'usage-outbox-worker': { archivos: ['usage-outbox-worker/index.ts'], patrones: [CLAVE_SERVIDOR] },
    'integration-worker': { archivos: ['integration-worker/index.ts'], patrones: [CLAVE_SERVIDOR] },
    'connector-pull': { archivos: ['connector-pull/index.ts'], patrones: [CLAVE_SERVIDOR] },
    'invoicing-worker': { archivos: ['invoicing-worker/index.ts'], patrones: [CLAVE_SERVIDOR] },
    'domain-reverify': { archivos: ['domain-reverify/index.ts'], patrones: [CLAVE_SERVIDOR] },
    // Contenido público: lee como la vitrina, sin clave de servicio (abajo).
    'storefront-seo': { archivos: ['storefront-seo/index.ts'], patrones: [/anonClient\(\)/] },
  }

  // `contenido publico` no autentica a nadie: su única defensa es NO tener con
  // qué saltarse la RLS. Ni service_role ni el cliente de servicio.
  const publicas = abiertas
    .filter(({ i }) => /^# D-18 · contenido publico:/.test(lineas[i - 1] ?? ''))
    .map(({ linea }) => linea.slice('[functions.'.length, -1))

  it('hay al menos una función de contenido público (storefront-seo)', () => {
    expect(publicas).toContain('storefront-seo')
  })

  it.each(publicas)('%s (contenido público) no usa service_role', (funcion) => {
    const src = (VERIFICA[funcion]?.archivos ?? [`${funcion}/index.ts`]).map((a) => leer(join(FUNCTIONS, a))).join('\n')
    expect(src).not.toMatch(/serviceClient\s*\(|SUPABASE_SERVICE_ROLE_KEY/)
  })

  it.each(abiertas.map(({ linea }) => linea.slice('[functions.'.length, -1)))(
    '%s verifica en su código lo que declara',
    (funcion) => {
      const esperado = VERIFICA[funcion]
      expect(esperado, `${funcion}: verify_jwt = false sin verificación declarada en este test`).toBeDefined()
      const src = esperado!.archivos.map((archivo) => leer(join(FUNCTIONS, archivo))).join('\n')
      for (const patron of esperado!.patrones) expect(src, `${funcion}: falta ${patron}`).toMatch(patron)
    },
  )
})

describe('D-19 · CORS cerrado por defecto', () => {
  it('ninguna función escribe el comodín a mano', () => {
    const conComodin = TODOS.filter((ruta) => rel(ruta) !== '_shared/cors.ts')
      .filter((ruta) => /Access-Control-Allow-Origin['"]?\s*[:,]\s*['"]\*['"]/.test(leer(ruta)))
      .map(rel)
    expect(conComodin).toEqual([])
  })

  it('PUBLIC_ORIGINS solo en las funciones públicas declaradas', () => {
    const usan = ENTRADAS.filter((ruta) => /\bPUBLIC_ORIGINS\b/.test(leer(ruta))).map(rel)
    for (const archivo of usan) expect(PUBLICAS_CORS.has(archivo), archivo).toBe(true)
  })
})
