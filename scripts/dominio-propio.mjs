#!/usr/bin/env node
/**
 * Dominio propio — la parte del OPERADOR (2026-12-15).
 *
 * El comercio hace solo lo suyo en Configuración › Dominio: escribe el dominio,
 * publica el TXT y lo verifica (Edge Function `domain-verify`). Lo que queda es
 * de la plataforma y vive aquí:
 *
 *   listar                       Todos los dominios; primero los verificados sin conectar.
 *   registros <dominio> <r>...   Carga los registros que el hosting asignó a ese dominio,
 *                                para que la guía del comercio se los enseñe.
 *                                Cada <r> es TIPO:host:valor[:propósito], con propósito
 *                                `site` (apunta al sitio) o `certificate` (valida https).
 *   conectar <dominio>           Marca el sitio como conectado y agrega https://<dominio>
 *                                a las URL permitidas de Supabase Auth.
 *   desconectar <dominio>        Lo contrario (no quita la URL de Auth: hazlo a mano si toca).
 *
 * Orden habitual con Amplify:
 *   1. `listar` → aparece el dominio verificado.
 *   2. Amplify › Dominios personalizados › Agregar dominio. Amplify da DOS registros
 *      CNAME: el de validación del certificado y el que apunta al sitio.
 *   3. `registros www.cliente.pe "CNAME:_abc.www.cliente.pe:_xyz.acm-validations.aws:certificate" "CNAME:www.cliente.pe:d111.cloudfront.net:site"`
 *   4. El comercio los publica (los ve en su pantalla y puede comprobarlos).
 *   5. Cuando Amplify marca el dominio como disponible: `conectar www.cliente.pe`.
 *
 * Usa la Management API con `SUPABASE_ACCESS_TOKEN` y `VITE_SUPABASE_URL` del
 * `.env` (igual que `configurar-correo.mjs`). Las funciones de base que llama no
 * tienen EXECUTE para anon ni authenticated.
 *
 * Uso:  node scripts/dominio-propio.mjs <comando> [...]
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

function readEnv() {
  return Object.fromEntries(
    readFileSync(join(ROOT, '.env'), 'utf8')
      .split(/\r?\n/)
      .filter((l) => l && !l.startsWith('#') && l.includes('='))
      .map((l) => {
        const i = l.indexOf('=')
        return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')]
      }),
  )
}

/** Mismo patrón que `ebim.store_domain_or_fail`. */
export const DOMAIN_RE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const TYPES = new Set(['CNAME', 'A', 'AAAA', 'TXT', 'ALIAS'])

/** `TIPO:host:valor[:propósito]` → registro. Lanza con un mensaje claro si no encaja. */
export function parseRecord(spec) {
  const [type, host, value, purpose, ...rest] = String(spec).split(':')
  const t = (type ?? '').toUpperCase()
  if (!TYPES.has(t) || !host || !value || rest.length > 0) {
    throw new Error(`Registro inválido «${spec}». Formato: TIPO:host:valor[:site|certificate]`)
  }
  if (purpose && !['site', 'certificate'].includes(purpose)) {
    throw new Error(`Propósito inválido «${purpose}»: usa site o certificate`)
  }
  return { type: t, host: host.toLowerCase(), value, ...(purpose ? { purpose } : {}) }
}

/** Añade `https://<dominio>/**` a la lista separada por comas de Auth, sin duplicar. */
/**
 * Quita el dominio de las URL permitidas de Auth (inverso de `withAllowedUrl`).
 *
 * 2026-12-15 · revisión de seguridad (QA-01): el dominio lo controla el COMERCIO
 * por DNS. En la lista de Auth sería un `redirect_to` válido para TODO el
 * proyecto: podría pedir la recuperación de contraseña de un usuario de OTRO
 * tenant con `redirect_to` a su dominio y recibir su sesión. Hasta que haya un
 * handoff propio desde el dominio de la plataforma, no se agrega y se limpia.
 */
export function withoutAllowedUrl(list, domain) {
  const url = `https://${domain}/**`
  return String(list ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && s !== url)
    .join(',')
}

export function withAllowedUrl(list, domain) {
  const entries = String(list ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const url = `https://${domain}/**`
  return entries.includes(url) ? entries.join(',') : [...entries, url].join(',')
}

/** Escapa un literal para SQL. */
const lit = (value) => `'${String(value).replace(/'/g, "''")}'`

async function main() {
  const [command, domainArg, ...rest] = process.argv.slice(2)
  const env = readEnv()
  if (!env.SUPABASE_ACCESS_TOKEN || !env.VITE_SUPABASE_URL) {
    throw new Error('Faltan SUPABASE_ACCESS_TOKEN o VITE_SUPABASE_URL en .env')
  }
  const ref = new URL(env.VITE_SUPABASE_URL).hostname.split('.')[0]

  async function api(method, path, body) {
    const r = await fetch(`https://api.supabase.com/v1/projects/${ref}${path}`, {
      method,
      headers: { Authorization: `Bearer ${env.SUPABASE_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await r.text()
    if (!r.ok) throw new Error(`${method} ${path} → ${r.status}: ${text.slice(0, 300)}`)
    return text ? JSON.parse(text) : null
  }
  const sql = (query) => api('POST', '/database/query', { query })

  const domain = (domainArg ?? '').toLowerCase().trim()
  const needDomain = () => {
    if (!DOMAIN_RE.test(domain)) throw new Error(`Dominio inválido: «${domainArg ?? ''}»`)
  }

  switch (command) {
    case 'listar': {
      const rows = await sql('select * from ebim.custom_domains_overview()')
      if (!rows?.length) {
        console.log('Ninguna tienda tiene dominio propio.')
        return
      }
      console.table(
        rows.map((r) => ({
          dominio: r.domain,
          tienda: r.store_slug,
          estado_tienda: r.store_status,
          verificacion: r.status,
          verificado: r.verified_at ?? '',
          registros: Array.isArray(r.dns_records) ? r.dns_records.length : 0,
          conectado: r.connected_at ?? 'PENDIENTE',
        })),
      )
      return
    }
    case 'registros': {
      needDomain()
      if (rest.length === 0) throw new Error('Indica al menos un registro TIPO:host:valor[:propósito]')
      const records = rest.map(parseRecord)
      const out = await sql(`select ebim.custom_domain_set_records(${lit(domain)}, ${lit(JSON.stringify(records))}::jsonb) as r`)
      console.log(JSON.stringify(out?.[0]?.r ?? out, null, 2))
      return
    }
    case 'conectar': {
      needDomain()
      const out = await sql(`select ebim.custom_domain_mark_connected(${lit(domain)}, true) as r`)
      // NO se agrega a las URL permitidas de Auth: ver `withoutAllowedUrl`. Los
      // correos de cuenta (recuperar contraseña, confirmar) vuelven a la URL de
      // la plataforma hasta que exista un handoff seguro hacia el dominio.
      console.log('Auth: el dominio del comercio NO se agrega a las URL permitidas (seguridad, ver DOMINIO_PROPIO.md).')
      console.log(JSON.stringify(out?.[0]?.r ?? out, null, 2))
      return
    }
    case 'desconectar': {
      needDomain()
      const out = await sql(`select ebim.custom_domain_mark_connected(${lit(domain)}, false) as r`)
      // Limpia una entrada que hubiera dejado una versión anterior del script.
      const auth = await api('GET', '/config/auth')
      const next = withoutAllowedUrl(auth?.uri_allow_list, domain)
      if (next !== (auth?.uri_allow_list ?? '')) {
        await api('PATCH', '/config/auth', { uri_allow_list: next })
        console.log(`Auth: https://${domain}/** retirado de las URL permitidas.`)
      }
      console.log(JSON.stringify(out?.[0]?.r ?? out, null, 2))
      return
    }
    default:
      console.log('Uso: node scripts/dominio-propio.mjs listar | registros <dominio> <TIPO:host:valor[:propósito]>... | conectar <dominio> | desconectar <dominio>')
      process.exitCode = command ? 1 : 0
  }
}

// Solo corre como programa: los tests importan las funciones puras.
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => {
    console.error(`[dominio-propio] ${error.message}`)
    process.exit(1)
  })
}
