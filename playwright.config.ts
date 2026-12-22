import { defineConfig, devices } from '@playwright/test'

/**
 * E2E de la vitrina.
 *
 * ## Por qué `.e2e.ts` y no `.spec.ts`
 *
 * Vitest no declara `include`, así que usa el patrón por defecto —`.test.` y
 * `.spec.`— y se llevaría estos archivos por delante: intentaría ejecutarlos en
 * jsdom, sin navegador ni servidor, y 2924 tests verdes pasarían a rojo por un
 * problema de nombres. Con otra extensión los dos corredores se ignoran sin que
 * haya que tocar la configuración del que ya funciona.
 *
 * ## Contra datos REALES
 *
 * El servidor de desarrollo levanta con el `.env` del repositorio, así que esto
 * recorre el catálogo de verdad del proyecto de demo. Es deliberado: lo que hay
 * que validar antes de una demo es la demo, no un catálogo de mentira. El precio
 * de esa decisión es que la suite depende de la red y del estado del tenant, y
 * por eso `demo-preflight.mjs` existe y se corre antes.
 *
 * ## Móvil y escritorio, siempre las dos
 *
 * El punto 5 del prompt de validación pide las dos, y una vitrina que solo se ha
 * mirado en escritorio es media vitrina: la mitad de quien compra llega por
 * teléfono.
 */
/**
 * Puerto del servidor de desarrollo. `E2E_PORT` por si el 5173 lo ocupa otra
 * app: `reuseExistingServer` se engancharía a ella y las pruebas recorrerían
 * otra aplicación.
 */
const PORT = process.env.E2E_PORT ?? '5173'
const BASE_URL = `http://localhost:${PORT}`

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  // Contra un servidor real hay latencia de red en cada paso.
  timeout: 60_000,
  expect: { timeout: 15_000 },
  // En serie: comparten el mismo tenant y el mismo carrito de localStorage.
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],

  use: {
    baseURL: BASE_URL,
    // Rastro solo del intento fallido: es lo que se abre para entender el fallo,
    // y guardarlo siempre llena el disco de recorridos que nadie mira.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'es-PE',
  },

  /**
   * Dos familias de proyectos.
   *
   * `escritorio` y `movil` recorren la vitrina SIN crear nada: se pueden correr
   * contra la demo real antes de enseñarla.
   *
   * `comercio-*` (hardening H09-H11) recorren las tres experiencias de compra
   * —consumidor, comercio y empresa— hasta el PEDIDO, con cuentas de fixture que
   * llegan por entorno (`scripts/e2e-local-fixtures.mjs` en una pila local). Van
   * aparte porque crean pedidos de verdad: no se lanzan contra una demo por
   * accidente al escribir `--project=escritorio`.
   */
  projects: [
    { name: 'escritorio', testIgnore: '**/commerce/**', use: { ...devices['Desktop Chrome'] } },
    /**
     * `movil` ignora la matriz visual de V3 · P13 a propósito: esa suite fija su
     * propio ancho en cada celda —1280, 768 y 390— así que correrla también en
     * un proyecto de teléfono sería ejecutar las mismas nueve celdas dos veces
     * con el mismo resultado.
     */
    {
      name: 'movil',
      testIgnore: ['**/commerce/**', '**/visual-matrix.e2e.ts'],
      use: { ...devices['Pixel 5'] },
    },
    {
      name: 'comercio-escritorio',
      testMatch: '**/commerce/*.e2e.ts',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    { name: 'comercio-movil', testMatch: '**/commerce/*.e2e.ts', use: { ...devices['Pixel 5'] } },
  ],

  webServer: {
    command: `npm run dev -- --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: true,
    timeout: 120_000,
    // La plataforma es este mismo servidor: en un dominio propio simulado
    // (`dominio-propio.e2e.ts`), `/admin` y los enlaces de correo de Auth van a
    // ella (DOM-07). En la propia plataforma no cambia nada: `platformUrl`
    // descarta el host actual.
    env: { VITE_PLATFORM_URL: BASE_URL },
  },
})
