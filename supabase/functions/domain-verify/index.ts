/**
 * `domain-verify` — el botón «Verificar ahora» de Configuración › Dominio.
 *
 * Comprueba en el DNS público que el comercio publicó el TXT
 * `_ebim-verify.<dominio>` con el token que le dio `store_domain_claim`, y
 * registra el resultado. Es el ÚNICO camino por el que un dominio pasa a
 * `verified` (y con eso la vitrina empieza a abrir por ese nombre).
 *
 * ## Autorización, en dos tiempos
 *
 *  1. Con el token de quien llama: `store_domain_overview` exige sesión,
 *     sociedad ACTIVA y owner/admin, y una tienda de otro tenant ni se ve.
 *     De ahí salen el dominio y el token a comprobar; nunca del cuerpo.
 *  2. Con service_role: `store_domain_record_check`, sin EXECUTE para el
 *     navegador, vuelve a cruzar dominio y token con la fila bloqueada.
 *
 * El cuerpo solo trae `store_id`. Lo que se comprueba y lo que se escribe no lo
 * decide el cliente.
 */
import { assertNotSuiteOperator } from '../_shared/auth.ts'
import { parseAllowedOrigins } from '../_shared/cors.ts'
import { AppError, badRequest, fromDatabaseError } from '../_shared/errors.ts'
import { serveJson } from '../_shared/http.ts'
import {
  checkConnectionRecords,
  checkVerificationTxt,
  isValidDomain,
  parseConnectionRecords,
} from '../_shared/domains/dnsVerify.ts'
import { rejectUnknownFields, requireUuid } from '../_shared/validation.ts'
import { serviceClient, userClient } from '../_runtime/clients.ts'
import { requireVerifiedTenantContext } from '../_runtime/verify.ts'

/** Una comprobación cada tantos segundos por tienda: el DNS no cambia más rápido. */
const MIN_INTERVAL_MS = 10_000

type Overview = {
  store_id: string
  domain: string | null
  entitled: boolean
  status: string
  token: string | null
  checked_at: string | null
  dns_records: unknown
  [key: string]: unknown
}

function parseOverview(raw: unknown): Overview {
  if (!raw || typeof raw !== 'object') throw new AppError('ERROR_INTERNO', 'Respuesta inesperada', 500)
  return raw as Overview
}

const handler = serveJson(
  {
    allowedOrigins: parseAllowedOrigins(Deno.env.get('EBIM_ADMIN_ORIGINS')),
    service: 'domain-verify',
  },
  async ({ request, body, trace }) => {
    const { context } = await requireVerifiedTenantContext(request)
    assertNotSuiteOperator(context.email)
    rejectUnknownFields(body, ['store_id'])
    const storeId = requireUuid(body, 'store_id')

    const { data: rawOverview, error } = await userClient(request, trace).rpc('store_domain_overview', {
      p_store_id: storeId,
    })
    if (error) throw fromDatabaseError(error)
    const overview = parseOverview(rawOverview)

    if (!overview.entitled) {
      throw new AppError('MODULO_NO_CONTRATADO', 'El dominio propio exige el modulo de marca blanca', 403)
    }
    const domain = (overview.domain ?? '').toLowerCase()
    if (!domain || !isValidDomain(domain)) {
      throw badRequest('DOMINIO_NO_DECLARADO', 'La tienda no tiene un dominio propio valido')
    }
    if (!overview.token) {
      throw badRequest('DOMINIO_SIN_TOKEN', 'Primero genera el registro de verificacion')
    }

    // Límite de frecuencia ATÓMICO antes de cualquier consulta DNS, también con el
    // dominio ya verificado (QA-01, 2026-12-15). Es un UPDATE condicional en la
    // base: dos peticiones en paralelo no pueden pasar a la vez, y no depende de
    // `checked_at`, que un dominio verificado ya no vuelve a escribir.
    const { data: slot, error: slotError } = await serviceClient(trace).rpc('store_domain_take_check_slot', {
      p_store_id: storeId,
      p_min_seconds: Math.round(MIN_INTERVAL_MS / 1000),
    })
    if (slotError) throw fromDatabaseError(slotError)
    if (slot !== true) {
      return { status: 200, body: { data: { ...overview, connection: [], throttled: true } } }
    }

    const records = parseConnectionRecords(overview.dns_records)
    const connection = records.length > 0 ? await checkConnectionRecords(fetch, records) : []

    // Ya verificado: no se vuelve a escribir nada, solo se informa la conexión.
    if (overview.status === 'verified') {
      return { status: 200, body: { data: { ...overview, connection, throttled: false } } }
    }

    const result = await checkVerificationTxt(fetch, domain, overview.token)

    const { data: recorded, error: e2 } = await serviceClient(trace).rpc('store_domain_record_check', {
      p_store_id: storeId,
      p_domain: domain,
      p_token: overview.token,
      p_result: result,
      p_requested_by: context.userId,
    })
    if (e2) throw fromDatabaseError(e2)

    const update = recorded && typeof recorded === 'object' ? (recorded as Record<string, unknown>) : {}
    return { status: 200, body: { data: { ...overview, ...update, connection, throttled: false } } }
  },
)

Deno.serve(handler)
