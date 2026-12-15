// @vitest-environment node
/**
 * MFA en el borde (`_shared/mfa.ts`): de la respuesta de `my_mfa_status()` a un
 * 403 con código que el front entiende. Una respuesta rara niega.
 */
import { describe, expect, it } from 'vitest'
import { mfaGate, parseMfaStatus } from '../functions/_shared/mfa.ts'

const ok = { aal: 'aal1', has_factor: false, role: 'viewer', role_required: false, required: false, satisfied: true }

describe('mfaGate', () => {
  it('deja pasar cuando la base dice que se cumple', () => {
    expect(mfaGate(ok)).toBeNull()
    expect(mfaGate({ ...ok, aal: 'aal2', has_factor: true, required: true, satisfied: true })).toBeNull()
  })

  it('con factor y sin reto: MFA_REQUERIDO (llevar al código)', () => {
    const e = mfaGate({ ...ok, has_factor: true, required: true, satisfied: false })
    expect(e?.code).toBe('MFA_REQUERIDO')
    expect(e?.status).toBe(403)
  })

  it('rol obligado y sin factor: MFA_ALTA_REQUERIDA (llevar a vincular la app)', () => {
    const e = mfaGate({ ...ok, role_required: true, required: true, satisfied: false })
    expect(e?.code).toBe('MFA_ALTA_REQUERIDA')
    expect(e?.status).toBe(403)
  })

  it.each([null, undefined, 'satisfied', 42, {}, { ...ok, satisfied: 'true' }, { ...ok, aal: null }])(
    'una respuesta con forma inesperada (%j) niega',
    (raw) => {
      expect(parseMfaStatus(raw)).toBeNull()
      expect(mfaGate(raw)?.code).toBe('MFA_REQUERIDO')
    },
  )
})
