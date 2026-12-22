// @vitest-environment node
/**
 * EBIM-LT v1.3 · EBIM-STD-FE-001 · F-10: un solo `formatMoney` en la suite.
 *
 * La implementación vive en `supabase/functions/_shared/money.ts`; las
 * pantallas la importan vía `@/shared/lib/format` y los correos directamente.
 * Aquí se fija su salida y que ambos caminos son la MISMA función.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as money from '../functions/_shared/money.ts'
import * as format from '../../src/shared/lib/format'
import { formatTotal } from '../functions/_shared/notifications/customCopy.ts'

const { NO_AMOUNT } = money
/**
 * Intl separa símbolo y cifra con espacio NO separable (U+00A0), que es lo que
 * se quiere en pantalla: «S/» y el número nunca quedan en líneas distintas. En
 * las aserciones se escribe un espacio normal para que se lean.
 */
const legible = (texto: string | null) => texto?.replace(/\u00a0/g, ' ') ?? null
const formatMoney = (...args: Parameters<typeof money.formatMoney>) => legible(money.formatMoney(...args))
const formatMoneyOrDash = (...args: Parameters<typeof money.formatMoneyOrDash>) => legible(money.formatMoneyOrDash(...args))
const formatMoneyRound = (...args: Parameters<typeof money.formatMoneyRound>) => legible(money.formatMoneyRound(...args))

describe('formatMoney · PEN', () => {
  it('símbolo S/, separador de miles y dos decimales', () => {
    expect(formatMoney(1234.5, 'PEN')).toBe('S/ 1,234.50')
    expect(formatMoney(0, 'PEN')).toBe('S/ 0.00')
  })

  it('en inglés, el código (no hay símbolo propio en en-US)', () => {
    expect(formatMoney(1234.5, 'PEN', 'en')).toBe('PEN 1,234.50')
  })

  it('acepta el importe como texto, como llega de la base', () => {
    expect(formatMoney('715.2', 'PEN')).toBe('S/ 715.20')
    expect(formatMoney('  99.9 ', 'pen')).toBe('S/ 99.90')
  })
})

describe('formatMoney · espacio', () => {
  it('símbolo y cifra unidos por espacio no separable', () => {
    expect(money.formatMoney(5, 'PEN')).toBe('S/\u00a05.00')
  })
})

describe('formatMoney · USD', () => {
  it('en español sale el código, sin confundir el dólar con otra moneda', () => {
    expect(formatMoney(1234.5, 'USD')).toBe('USD 1,234.50')
  })

  it('en inglés, el símbolo $', () => {
    expect(formatMoney(1234.5, 'USD', 'en')).toBe('$1,234.50')
  })
})

describe('formatMoney · negativos', () => {
  it('el signo va delante del símbolo', () => {
    expect(formatMoney(-10, 'PEN')).toBe('-S/ 10.00')
    expect(formatMoney('-1234.5', 'USD', 'en')).toBe('-$1,234.50')
  })

  it('un negativo que redondea a cero no lleva signo', () => {
    expect(formatMoney(-0.004, 'PEN')).toBe('S/ 0.00')
    expect(formatMoney('-0.001', 'USD', 'en')).toBe('$0.00')
    expect(formatMoney(-0, 'PEN')).toBe('S/ 0.00')
  })
})

describe('formatMoney · redondeo', () => {
  it('siempre dos decimales, mitad hacia arriba (lejos del cero)', () => {
    expect(formatMoney(1.005, 'PEN')).toBe('S/ 1.01')
    expect(formatMoney('1.005', 'PEN')).toBe('S/ 1.01')
    expect(formatMoney(2.345, 'PEN')).toBe('S/ 2.35')
    expect(formatMoney(2.344, 'PEN')).toBe('S/ 2.34')
    expect(formatMoney(-2.345, 'PEN')).toBe('-S/ 2.35')
    expect(formatMoney(19.999, 'USD', 'en')).toBe('$20.00')
  })

  it('nunca más de dos decimales, aunque el dato traiga cuatro', () => {
    expect(formatMoney('12.3456', 'PEN')).toBe('S/ 12.35')
  })
})

describe('formatMoney · lo que no es dinero', () => {
  it('vacío, NaN o infinito → raya, nunca «S/ NaN» ni «S/ 0.00»', () => {
    expect(formatMoney('', 'PEN')).toBe(NO_AMOUNT)
    expect(formatMoney('abc', 'PEN')).toBe(NO_AMOUNT)
    expect(formatMoney(Number.NaN, 'PEN')).toBe(NO_AMOUNT)
    expect(formatMoney(Number.POSITIVE_INFINITY, 'PEN')).toBe(NO_AMOUNT)
  })

  it('moneda que Intl no conoce: su código y el número localizado', () => {
    expect(formatMoney(1234.5, 'XYZW')).toBe('XYZW 1,234.50')
  })

  it('formatMoneyOrDash: null → raya', () => {
    expect(formatMoneyOrDash(null, 'PEN')).toBe('—')
    expect(formatMoneyOrDash('5', 'PEN')).toBe('S/ 5.00')
  })

  it('formatMoneyRound: sin céntimos solo si es entero', () => {
    expect(formatMoneyRound(20, 'PEN')).toBe('S/ 20')
    expect(formatMoneyRound(20.5, 'PEN')).toBe('S/ 20.50')
  })
})

describe('una sola función para pantallas y correos', () => {
  it('@/shared/lib/format reexporta la misma función, no una copia', () => {
    expect(format.formatMoney).toBe(money.formatMoney)
    expect(format.formatMoneyOrDash).toBe(money.formatMoneyOrDash)
    expect(format.formatMoneyRound).toBe(money.formatMoneyRound)
    expect(format.currencySymbol).toBe(money.currencySymbol)
  })

  it('el total de los correos sale del mismo formateador', () => {
    expect(formatTotal('715.2', 'PEN')).toBe(money.formatMoney('715.2', 'PEN'))
    expect(formatTotal('', 'PEN')).toBeNull()
  })

  it('ninguna Edge Function formatea dinero por su cuenta', () => {
    const HERE = dirname(fileURLToPath(import.meta.url))
    const FUNCTIONS = join(HERE, '..', 'functions')
    const archivos = (dir: string): string[] =>
      readdirSync(dir).flatMap((nombre) => {
        const ruta = join(dir, nombre)
        if (statSync(ruta).isDirectory()) return archivos(ruta)
        return nombre.endsWith('.ts') && !nombre.endsWith('.test.ts') ? [ruta] : []
      })
    const rel = (ruta: string) => relative(FUNCTIONS, ruta).split(sep).join('/')
    const infractores = archivos(FUNCTIONS)
      .filter((ruta) => rel(ruta) !== '_shared/money.ts')
      .filter((ruta) => {
        const src = readFileSync(ruta, 'utf8')
        return (
          /style:\s*['"]currency['"]/.test(src) ||
          // «715.2 PEN» en una plantilla: importe y moneda pegados a mano.
          /\$\{e\('[a-z_]*(total|amount|price|balance|yesterday)'\)\}\s*\$\{e\('currency'\)\}/.test(src)
        )
      })
      .map(rel)
    expect(infractores).toEqual([])
  })
})
