/**
 * domain-reverify — re-verificación diaria del dominio propio (DOM-09, 2026-12-15).
 *
 * La llama pg_cron una vez al día (migración 20261215180000), con la misma clave
 * de trabajador que `integration-worker` en la cabecera `x-ebim-worker-key`. No
 * hay usuario: por eso `verify_jwt = false` y la clave se compara en tiempo
 * constante ANTES de crear el cliente con `service_role`.
 *
 * Para cada dominio verificado y CONECTADO comprueba sus registros de conexión
 * (los que el hosting asignó) en el DNS público y registra el resultado con
 * `custom_domain_record_recheck`, que decide: avisar, desactivar tras 7 días o
 * avisar que volvió. El TXT de verificación no se vuelve a exigir: borrarlo tras
 * verificar es habitual.
 */
import { timingSafeEqual } from '../_shared/auth.ts'
import { checkConnectionRecords, parseConnectionRecords } from '../_shared/domains/dnsVerify.ts'
import { decideRecheck } from '../_shared/domains/reverify.ts'
import { resolveTrace, traceHeaders } from '../_shared/observability/index.ts'
import { edgeSecurityHeaders } from '../_shared/securityHeaders.ts'
import { serviceClient } from '../_runtime/clients.ts'

const WORKER_KEY_HEADER = 'x-ebim-worker-key'

function json(body: unknown, status: number, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' },
  })
}

Deno.serve(async (request: Request): Promise<Response> => {
  const trace = resolveTrace(request)
  const headers = { ...edgeSecurityHeaders(), ...traceHeaders(trace) }

  if (request.method !== 'POST') {
    return json({ error: { code: 'METODO_NO_PERMITIDO', message: 'Solo POST' } }, 405, headers)
  }

  const expected = Deno.env.get('EBIM_WORKER_KEY') ?? ''
  if (expected.length < 32) {
    return json({ error: { code: 'WORKER_NO_CONFIGURADO', message: 'Falta EBIM_WORKER_KEY' } }, 500, headers)
  }
  if (!timingSafeEqual(request.headers.get(WORKER_KEY_HEADER) ?? '', expected)) {
    return json({ error: { code: 'NO_AUTENTICADO', message: 'Clave de trabajador inválida' } }, 401, headers)
  }

  const client = serviceClient(trace)
  const { data: rows, error } = await client.rpc('custom_domains_to_recheck')
  if (error) {
    return json({ error: { code: 'ERROR_INTERNO', message: 'No se pudo leer la lista de dominios' } }, 500, headers)
  }

  const summary: Record<string, number> = { checked: 0, ok: 0, lost: 0, unknown: 0, disabled: 0, restored: 0 }
  for (const row of (rows ?? []) as Array<{ store_id: string; dns_records: unknown }>) {
    summary.checked += 1
    const checks = await checkConnectionRecords(fetch, parseConnectionRecords(row.dns_records))
    const decision = decideRecheck(checks)
    if (decision === 'unknown') {
      summary.unknown += 1
      continue
    }
    const { data: outcome } = await client.rpc('custom_domain_record_recheck', {
      p_store_id: row.store_id,
      p_ok: decision === 'ok',
    })
    if (outcome === 'disabled') summary.disabled += 1
    else if (outcome === 'restored') summary.restored += 1
    else if (decision === 'ok') summary.ok += 1
    else summary.lost += 1
  }

  return json({ data: summary }, 200, headers)
})
