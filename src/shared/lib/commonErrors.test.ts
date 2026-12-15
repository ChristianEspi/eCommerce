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

describe('en TODAS las pantallas: UiError usa el mensaje común para los códigos transversales', () => {
  it('sin conexión, sesión, segundo factor, servidor y límite reemplazan el genérico de la pantalla', async () => {
    const { UiError } = await import('./appError')
    const ui = (code: string) => new UiError({ boundary: 'catalog', key: 'catalog.error.generic', code })
    expect(ui('SIN_CONEXION').key).toBe('errors.network')
    expect(ui('NO_AUTENTICADO').key).toBe('errors.session')
    expect(ui('MFA_REQUERIDO').key).toBe('errors.mfa')
    expect(ui('ERROR_INTERNO').key).toBe('errors.server')
    expect(ui('LIMITE_DE_TASA').key).toBe('errors.rateLimited')
  })

  it('los códigos de negocio de cada pantalla no cambian, y la suspensión sigue igual', async () => {
    const { UiError } = await import('./appError')
    expect(new UiError({ boundary: 'catalog', key: 'catalog.error.skuTaken' as MessageKey, code: 'SKU_DUPLICADO' }).key).toBe(
      'catalog.error.skuTaken',
    )
    expect(new UiError({ boundary: 'catalog', key: 'catalog.error.generic', code: 'TENANT_SUSPENDED' }).key).toBe(
      'tenantLifecycle.error',
    )
  })
})

describe('codeFromDbError reconoce la red y la sesión', () => {
  it('«Failed to fetch» con código vacío es SIN_CONEXION, no un código vacío', async () => {
    const { codeFromDbError } = await import('./appError')
    expect(codeFromDbError({ message: 'TypeError: Failed to fetch', code: '' })).toBe('SIN_CONEXION')
    expect(codeFromDbError({ message: 'TypeError: NetworkError when attempting to fetch resource.', code: '' })).toBe(
      'SIN_CONEXION',
    )
  })

  it('un token vencido (PGRST301/303) es NO_AUTENTICADO; un código de negocio sigue mandando', async () => {
    const { codeFromDbError } = await import('./appError')
    expect(codeFromDbError({ message: 'JWT expired', code: 'PGRST301' })).toBe('NO_AUTENTICADO')
    expect(codeFromDbError({ message: 'TIENDA_DOMINIO_DUPLICADO: ya lo usa otra', code: '22023' })).toBe(
      'TIENDA_DOMINIO_DUPLICADO',
    )
    expect(codeFromDbError({ message: '', code: '' })).toBe('ERROR_INTERNO')
  })
})
