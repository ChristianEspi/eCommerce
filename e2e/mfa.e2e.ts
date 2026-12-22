// El `test` base y no el de `consola.ts`: un código equivocado deja en consola
// el 422 legítimo de Supabase, que es justo lo que esta prueba provoca.
import { test, expect } from '@playwright/test'
import { totpFromSecret } from './totp'

/**
 * MFA de punta a punta en un navegador de verdad (MFA-12).
 *
 * Necesita una cuenta del backoffice con la verificación en dos pasos YA
 * activada y la clave manual de su app (la que la pantalla de alta muestra junto
 * al QR). Se pasan por entorno; nunca se escriben en el repo:
 *
 *   E2E_MFA_EMAIL=… E2E_MFA_PASSWORD=… E2E_MFA_SECRET=… npm run e2e -- mfa
 *
 * Sin esas variables la prueba se salta. En QAS la cuenta es
 * `e2e-mfa@example.com` (2026-12-22): rol `viewer` en Demo Previsión, la
 * tienda de datos sintéticos, con MFA ya verificado; sus datos viven solo en
 * el `.env` local. Con Playwright no se carga el `.env` solo:
 *
 *   set -a; eval "$(grep -E '^E2E_MFA_' .env)"; set +a; npm run e2e -- mfa
 *
 * El generador del código se prueba contra la RFC 6238 en `e2e/totp.test.ts`.
 */
const EMAIL = process.env.E2E_MFA_EMAIL
const PASSWORD = process.env.E2E_MFA_PASSWORD
const SECRET = process.env.E2E_MFA_SECRET

test.describe('verificación en dos pasos', () => {
  test.skip(!EMAIL || !PASSWORD || !SECRET, 'Faltan E2E_MFA_EMAIL / E2E_MFA_PASSWORD / E2E_MFA_SECRET')

  test('sin el código no entra; con un código malo tampoco; con el bueno, sí', async ({ page }) => {
    await page.goto('/login')
    await page.getByLabel('Correo corporativo').fill(EMAIL as string)
    await page.getByLabel('Contraseña', { exact: true }).fill(PASSWORD as string)
    await page.getByRole('button', { name: 'Entrar' }).click()

    // Después de la contraseña, la puerta del segundo factor, no el backoffice.
    await expect(page.getByText('Verificación en dos pasos').first()).toBeVisible()
    const codigo = page.getByLabel('Código de 6 dígitos')
    await expect(codigo).toBeVisible()

    // Un código que no corresponde: no entra y lo dice.
    const bueno = totpFromSecret(SECRET as string)
    const malo = bueno === '000000' ? '111111' : '000000'
    await codigo.fill(malo)
    await page.getByRole('button', { name: 'Verificar y entrar' }).click()
    await expect(page.getByRole('alert').filter({ hasText: 'El código no es correcto' })).toBeVisible()

    // El código actual de la app: entra al backoffice.
    await codigo.fill(totpFromSecret(SECRET as string))
    await page.getByRole('button', { name: 'Verificar y entrar' }).click()
    await expect(page.getByRole('button', { name: 'Verificar y entrar' })).toBeHidden({ timeout: 20_000 })
    await expect(page).toHaveURL(/\/app/)
  })
})
