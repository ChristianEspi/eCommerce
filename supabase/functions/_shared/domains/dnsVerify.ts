/**
 * Verificación del dominio propio por DNS — lógica pura, sin Deno ni red.
 *
 * La Edge Function `domain-verify` le inyecta `fetch`; los tests, uno falso.
 *
 * ## Por qué DNS sobre HTTPS y no `Deno.resolveDns`
 *
 * Porque el resultado tiene que ser el que ve INTERNET, no el resolutor del
 * contenedor donde corre la función (que puede tener caché, o no existir en el
 * runtime de Supabase). Se pregunta a dos resolutores públicos en orden: si el
 * primero no responde, el segundo; si ninguno responde, el resultado es
 * `dns_unavailable` y NO `txt_missing` — decirle al comercio «no encontramos tu
 * registro» cuando en realidad no pudimos preguntar le haría tocar un DNS que
 * estaba bien.
 */

export type DnsCheckResult = 'ok' | 'txt_missing' | 'txt_mismatch' | 'dns_unavailable'

export type DohResolver = { name: string; url: (host: string, type: DnsType) => string }

export type DnsType = 'TXT' | 'CNAME'

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>

/** Tipos numéricos de RFC 1035 que se leen de la respuesta JSON. */
const TYPE_CODE: Record<DnsType, number> = { TXT: 16, CNAME: 5 }

export const DEFAULT_RESOLVERS: readonly DohResolver[] = [
  {
    name: 'cloudflare',
    url: (host, type) =>
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`,
  },
  {
    name: 'google',
    url: (host, type) => `https://dns.google/resolve?name=${encodeURIComponent(host)}&type=${type}`,
  },
]

/** Prefijo del registro TXT de verificación. */
export const VERIFY_PREFIX = '_ebim-verify.'

/** Mismo patrón que `ebim.store_domain_or_fail`: nunca se pregunta por un nombre arbitrario. */
const DOMAIN_RE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

export function isValidDomain(domain: string): boolean {
  return domain.length <= 253 && DOMAIN_RE.test(domain)
}

export function verificationHost(domain: string): string {
  return `${VERIFY_PREFIX}${domain.toLowerCase()}`
}

/**
 * El texto de un TXT tal como lo devuelven los resolutores JSON: entre comillas
 * y, si es largo, en varios trozos `"abc" "def"` que se concatenan (RFC 7208
 * §3.3). Se quitan las comillas y se unen.
 */
export function txtValue(data: string): string {
  const trimmed = data.trim()
  const chunks = trimmed.match(/"((?:[^"\\]|\\.)*)"/g)
  if (!chunks) return trimmed
  return chunks.map((c) => c.slice(1, -1).replace(/\\(.)/g, '$1')).join('')
}

/** Lo que el comercio puede pegar: el token solo o `ebim-verify=<token>`. */
export function txtMatchesToken(value: string, token: string): boolean {
  const v = value.trim().toLowerCase()
  const t = token.trim().toLowerCase()
  return v === t || v === `ebim-verify=${t}`
}

type DohAnswer = { type?: number; data?: string }
type DohJson = { Status?: number; Answer?: DohAnswer[] }

export type Lookup =
  | { kind: 'answers'; values: string[] }
  | { kind: 'nxdomain' }
  | { kind: 'unavailable' }

/** Una consulta a UN resolutor. Nunca lanza: lo inesperado es `unavailable`. */
export async function queryResolver(
  fetcher: Fetcher,
  resolver: DohResolver,
  host: string,
  type: DnsType,
  timeoutMs = 5000,
): Promise<Lookup> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeoutMs)
  try {
    const response = await fetcher(resolver.url(host, type), {
      headers: { accept: 'application/dns-json' },
      signal: abort.signal,
      redirect: 'error',
    })
    if (!response.ok) return { kind: 'unavailable' }
    const json = (await response.json()) as DohJson
    // 3 = NXDOMAIN: el nombre no existe. 0 = NOERROR (con o sin respuestas).
    if (json.Status === 3) return { kind: 'nxdomain' }
    if (json.Status !== 0) return { kind: 'unavailable' }
    const values = (json.Answer ?? [])
      .filter((a) => a.type === TYPE_CODE[type] && typeof a.data === 'string')
      .map((a) => (type === 'TXT' ? txtValue(a.data as string) : (a.data as string).trim().toLowerCase().replace(/\.$/, '')))
    return { kind: 'answers', values }
  } catch {
    return { kind: 'unavailable' }
  } finally {
    clearTimeout(timer)
  }
}

/** El primer resolutor que responda manda; si ninguno responde, `unavailable`. */
export async function lookup(
  fetcher: Fetcher,
  host: string,
  type: DnsType,
  resolvers: readonly DohResolver[] = DEFAULT_RESOLVERS,
): Promise<Lookup> {
  for (const resolver of resolvers) {
    const result = await queryResolver(fetcher, resolver, host, type)
    if (result.kind !== 'unavailable') return result
  }
  return { kind: 'unavailable' }
}

/** ¿Está publicado el token en `_ebim-verify.<dominio>`? */
export async function checkVerificationTxt(
  fetcher: Fetcher,
  domain: string,
  token: string,
  resolvers: readonly DohResolver[] = DEFAULT_RESOLVERS,
): Promise<DnsCheckResult> {
  const result = await lookup(fetcher, verificationHost(domain), 'TXT', resolvers)
  if (result.kind === 'unavailable') return 'dns_unavailable'
  if (result.kind === 'nxdomain' || result.values.length === 0) return 'txt_missing'
  return result.values.some((v) => txtMatchesToken(v, token)) ? 'ok' : 'txt_mismatch'
}

export type ConnectionRecord = { type: string; host: string; value: string; purpose?: string }
export type ConnectionCheck = ConnectionRecord & { status: 'ok' | 'missing' | 'different' | 'unknown' }

/**
 * Comprobación INFORMATIVA de los registros de conexión que cargó el operador:
 * solo los CNAME, que son los que se pueden comparar sin ambigüedad. No cambia
 * ningún estado: conectar el sitio lo confirma el operador.
 */
export async function checkConnectionRecords(
  fetcher: Fetcher,
  records: readonly ConnectionRecord[],
  resolvers: readonly DohResolver[] = DEFAULT_RESOLVERS,
): Promise<ConnectionCheck[]> {
  const out: ConnectionCheck[] = []
  for (const record of records) {
    if (record.type !== 'CNAME') {
      out.push({ ...record, status: 'unknown' })
      continue
    }
    const host = record.host.toLowerCase().replace(/\.$/, '')
    const expected = record.value.toLowerCase().replace(/\.$/, '')
    const result = await lookup(fetcher, host, 'CNAME', resolvers)
    const status =
      result.kind === 'unavailable'
        ? 'unknown'
        : result.kind === 'nxdomain' || result.values.length === 0
          ? 'missing'
          : result.values.includes(expected)
            ? 'ok'
            : 'different'
    out.push({ ...record, status })
  }
  return out
}

/** Lo que devuelve la base en `dns_records`, validado sin confiar en la forma. */
export function parseConnectionRecords(raw: unknown): ConnectionRecord[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const r = item as Record<string, unknown>
    if (typeof r.type !== 'string' || typeof r.host !== 'string' || typeof r.value !== 'string') return []
    return [{
      type: r.type,
      host: r.host,
      value: r.value,
      ...(typeof r.purpose === 'string' ? { purpose: r.purpose } : {}),
    }]
  })
}
