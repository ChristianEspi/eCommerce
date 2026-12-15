import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import { codeFromDbError } from '@/shared/lib/appError'
import { DOMAIN_VERIFY_FUNCTION, STORE_DOMAIN_CLAIM_RPC, STORE_DOMAIN_OVERVIEW_RPC } from '@/shared/lib/db-schema'
import { codeFromInvokeError } from '@/shared/lib/edgeError'
import { tryGetSupabaseClient } from '@/shared/lib/supabase'

/**
 * Configuración › Dominio (2026-12-15).
 *
 * Tres caminos, cada uno con su dueño:
 *  · leer el estado: `store_domain_overview` (owner/admin, sociedad activa);
 *  · pedir el registro TXT: `store_domain_claim` (el token lo genera la base);
 *  · verificar: la Edge Function `domain-verify`, que consulta el DNS público y
 *    es la única que puede pasar el dominio a `verified`.
 *
 * El dominio en sí se escribe en Tiendas (`update_store`): aquí no se edita,
 * para que haya UN lugar donde cambia y su reinicio de verificación.
 */

export const DOMAIN_STATUSES = ['none', 'pending', 'verified', 'failed'] as const
export type DomainStatus = (typeof DOMAIN_STATUSES)[number]

export const CHECK_RESULTS = ['ok', 'txt_missing', 'txt_mismatch', 'dns_unavailable'] as const
export type CheckResult = (typeof CHECK_RESULTS)[number]

const recordSchema = z.object({
  type: z.string(),
  host: z.string(),
  value: z.string(),
  purpose: z.string().optional(),
})
export type DnsRecord = z.infer<typeof recordSchema>

const connectionSchema = recordSchema.extend({
  status: z.enum(['ok', 'missing', 'different', 'unknown']),
})
export type ConnectionCheck = z.infer<typeof connectionSchema>

const overviewSchema = z.object({
  store_id: z.string(),
  store_status: z.string().catch('draft'),
  domain: z.string().nullable(),
  entitled: z.boolean(),
  status: z.enum(DOMAIN_STATUSES).catch('none'),
  verification_host: z.string().nullable(),
  token: z.string().nullable(),
  verified_at: z.string().nullable(),
  checked_at: z.string().nullable(),
  check_result: z.enum(CHECK_RESULTS).nullable().catch(null),
  dns_records: z.array(recordSchema).catch([]),
  connected_at: z.string().nullable(),
})
export type DomainOverview = z.infer<typeof overviewSchema>

const verifySchema = overviewSchema.extend({
  connection: z.array(connectionSchema).catch([]),
  throttled: z.boolean().catch(false),
})
export type DomainVerifyResult = z.infer<typeof verifySchema>

export class DomainError extends Error {
  readonly code: string
  constructor(code: string) {
    super(code)
    this.name = 'DomainError'
    this.code = code
  }
}

function client() {
  const supabase = tryGetSupabaseClient()
  if (!supabase) throw new DomainError('CONFIG_INCOMPLETA')
  return supabase
}

export async function fetchDomainOverview(storeId: string): Promise<DomainOverview> {
  const { data, error } = await client().rpc(STORE_DOMAIN_OVERVIEW_RPC, { p_store_id: storeId })
  if (error) throw new DomainError(codeFromDbError(error))
  const parsed = overviewSchema.safeParse(data)
  if (!parsed.success) throw new DomainError('RESPUESTA_INVALIDA')
  return parsed.data
}

export async function claimDomain(storeId: string): Promise<void> {
  const { error } = await client().rpc(STORE_DOMAIN_CLAIM_RPC, { p_store_id: storeId })
  if (error) throw new DomainError(codeFromDbError(error))
}

export async function verifyDomain(storeId: string): Promise<DomainVerifyResult> {
  const { data, error } = await client().functions.invoke<{ data: unknown }>(DOMAIN_VERIFY_FUNCTION, {
    body: { store_id: storeId },
  })
  if (error) throw new DomainError(await codeFromInvokeError(error))
  const parsed = verifySchema.safeParse(data?.data)
  if (!parsed.success) throw new DomainError('RESPUESTA_INVALIDA')
  return parsed.data
}

/**
 * Estado general que pinta el chip de arriba. Verificar y conectar son dos
 * pasos: «verificado» sin conexión NO es «activo», y decirlo evita que el
 * comercio anuncie una dirección que todavía no abre.
 */
export type DomainPhase = 'no_domain' | 'not_started' | 'pending' | 'failed' | 'verified' | 'live'

export function domainPhase(o: Pick<DomainOverview, 'domain' | 'status' | 'connected_at'>): DomainPhase {
  if (!o.domain) return 'no_domain'
  if (o.status === 'verified') return o.connected_at ? 'live' : 'verified'
  if (o.status === 'failed') return 'failed'
  if (o.status === 'pending') return 'pending'
  return 'not_started'
}

/**
 * Segundos niveles de dominios de país (`com.pe`, `gob.pe`, `co.uk`…): la ZONA
 * que administra el comercio está un nivel más abajo (`mitienda.com.pe`).
 */
const SECOND_LEVEL = new Set(['com', 'net', 'org', 'gob', 'edu', 'nom', 'mil', 'sld', 'co', 'ac', 'or', 'ne', 'go'])

/**
 * La zona DNS donde vive el dominio: lo que el comercio administra en su panel
 * (`mitienda.pe`, `mitienda.com.pe`). Heurística deliberadamente simple: cubre
 * los dominios de país con segundo nivel genérico, que son los de Perú.
 */
export function dnsZone(domain: string): string {
  const labels = domain.toLowerCase().replace(/\.$/, '').split('.').filter(Boolean)
  if (labels.length <= 2) return labels.join('.')
  const tld = labels[labels.length - 1] ?? ''
  const sld = labels[labels.length - 2] ?? ''
  const size = tld.length === 2 && SECOND_LEVEL.has(sld) ? 3 : 2
  return labels.slice(-size).join('.')
}

/**
 * Lo que los paneles de DNS piden en «Nombre»: el host SIN la zona al final.
 *
 * 2026-12-15: antes se quitaba el dominio de la TIENDA entero, y para un
 * subdominio eso estaba mal: para `www.mitienda.pe` la pantalla decía
 * `_ebim-verify` y hacía falta `_ebim-verify.www` (la zona es `mitienda.pe`), y
 * el CNAME del sitio salía como `@`, que apuntaría la raíz. Lo detectó el
 * administrador del DNS al probar `tienda1-test.ebim.pe`.
 */
export function relativeHost(host: string, domain: string): string {
  const h = host.toLowerCase().replace(/\.$/, '')
  const zone = dnsZone(domain)
  if (h === zone) return '@'
  return h.endsWith(`.${zone}`) ? h.slice(0, -(zone.length + 1)) : h
}

/** ¿El dominio es la raíz de su zona (`mitienda.pe`, `mitienda.com.pe`) y no un subdominio? */
export function isApexDomain(domain: string): boolean {
  return dnsZone(domain) === domain.toLowerCase().replace(/\.$/, '')
}

const keyOf = (storeId: string | null) => ['custom-domain', storeId] as const

export function useDomainOverview(storeId: string | null) {
  return useQuery({
    queryKey: keyOf(storeId),
    enabled: Boolean(storeId),
    queryFn: () => fetchDomainOverview(storeId as string),
  })
}

export function useClaimDomain(storeId: string | null) {
  const qc = useQueryClient()
  return useMutation<void, DomainError>({
    mutationFn: () => claimDomain(storeId as string),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keyOf(storeId) }),
  })
}

export function useVerifyDomain(storeId: string | null) {
  const qc = useQueryClient()
  return useMutation<DomainVerifyResult, DomainError>({
    mutationFn: () => verifyDomain(storeId as string),
    onSuccess: (result) => {
      // Lo que guarda la caché es el estado; la comprobación de conexión es de este clic.
      qc.setQueryData(keyOf(storeId), overviewSchema.parse(result))
    },
  })
}
