import { describe, expect, it } from 'vitest'
import { es } from '@/shared/i18n/messages'
import type { MessageKey } from '@/shared/i18n/messages'
import { commonErrorText } from './commonErrors'
import { codeFromInvokeError, INTERNAL_ERROR_CODE, NETWORK_ERROR_CODE, SESSION_ERROR_CODE } from './edgeError'

/** 2026-12-15 · Los fallos comunes dicen qué pasó y qué hacer; lo desconocido, su código. */
const t = (key: MessageKey) => es[key]

describe('codeFromInvokeError distingue el tipo de fallo', () => {
  it('si la petición no llegó (sin red o bloqueada por CORS) → SIN_CONEXION', async () => {
    const error = Object.assign(new Error('Failed to send a request to the Edge Function'), { name: 'FunctionsFetchError' })
    expect(await codeFromInvokeError(error)).toBe(NETWORK_ERROR_CODE)
  })

  it('el código de negocio del cuerpo manda', async () => {
    const context = new Response(JSON.stringify({ error: { code: 'DOMINIO_SIN_TOKEN' } }), { status: 400 })
    expect(await codeFromInvokeError({ name: 'FunctionsHttpError', context })).toBe('DOMINIO_SIN_TOKEN')
  })

  it('un 401 sin cuerpo es la sesión; otro fallo sin cuerpo, el servidor', async () => {
    expect(await codeFromInvokeError({ name: 'FunctionsHttpError', context: new Response('no', { status: 401 }) })).toBe(
      SESSION_ERROR_CODE,
    )
    expect(await codeFromInvokeError({ name: 'FunctionsHttpError', context: new Response('<html>', { status: 502 }) })).toBe(
      INTERNAL_ERROR_CODE,
    )
  })
})

describe('commonErrorText', () => {
  it('sin conexión explica qué revisar, incluido probar desde localhost', () => {
    expect(commonErrorText('SIN_CONEXION', t)).toMatch(/No pudimos comunicarnos con el servidor.*localhost/)
  })

  it('sesión, segundo factor, servidor y suspensión tienen su texto', () => {
    expect(commonErrorText('NO_AUTENTICADO', t)).toMatch(/sesión venció/)
    expect(commonErrorText('MFA_REQUERIDO', t)).toMatch(/verificación en dos pasos/)
    expect(commonErrorText('ERROR_INTERNO', t)).toMatch(/servidor tuvo un problema/)
    expect(commonErrorText('TENANT_SUSPENDED', t)).toMatch(/suspendida/)
  })

  it('un código desconocido se muestra para poder pasarlo a soporte', () => {
    expect(commonErrorText('ALGO_RARO', t)).toBe(
      'No se pudo completar la acción (código ALGO_RARO). Si se repite, envía este código a soporte.',
    )
    expect(commonErrorText(null, t)).toMatch(/código DESCONOCIDO/)
  })
})
