/**
 * EL formateador de dinero de la suite (EBIM-LT v1.3 · EBIM-STD-FE-001 · F-10).
 *
 * Una sola implementación para las pantallas (`src/shared/lib/format.ts` la
 * reexporta) y para lo que sale del servidor (correos). Vive aquí, en
 * `_shared`, porque es TypeScript puro —sin Deno ni DOM—: Vite la empaqueta en
 * el front y el bundler de Supabase la incluye en cada Edge Function que la
 * importa. Ningún otro archivo formatea dinero por su cuenta: lo comprueban
 * `src/architecture.test.ts` y `supabase/tests/money.test.ts`.
 *
 * Reglas:
 *  - Moneda del dato, nunca cableada; siempre `Intl.NumberFormat`.
 *  - Siempre dos decimales, redondeo half-expand de `Intl` (1.005 → 1.01).
 *  - Un negativo que redondea a cero se pinta «S/ 0.00», no «-S/ 0.00».
 *  - El importe puede llegar como texto (`numeric::text` de la base). Texto
 *    vacío, `NaN` o infinito no son dinero: «—», nunca «S/ NaN» ni «S/ 0.00».
 */
export type MoneyLocale = 'es' | 'en'

const LOCALE_TAG: Record<MoneyLocale, string> = { es: 'es-PE', en: 'en-US' }

/** Raya para «no hay importe»: un cero en una columna de precios se lee como «gratis». */
export const NO_AMOUNT = '—'

function toNumber(amount: number | string): number | null {
  if (typeof amount === 'string' && amount.trim() === '') return null
  const value = typeof amount === 'string' ? Number(amount) : amount
  return Number.isFinite(value) ? value : null
}

/** −0.004 redondea a cero: sin el signo, que diría «debe» donde no hay nada. */
function sinCeroNegativo(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(Math.abs(value) * factor) === 0 ? 0 : value
}

export function formatMoney(amount: number | string, currency: string, locale: MoneyLocale = 'es'): string {
  const parsed = toNumber(amount)
  if (parsed === null) return NO_AMOUNT
  const value = sinCeroNegativo(parsed, 2)
  const code = currency.trim().toUpperCase()
  try {
    return new Intl.NumberFormat(LOCALE_TAG[locale], {
      style: 'currency',
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value)
  } catch {
    // Código de moneda que Intl no conoce: el número igual sale localizado.
    const number = new Intl.NumberFormat(LOCALE_TAG[locale], {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value)
    return code ? `${code} ${number}` : number
  }
}

/**
 * Importe de cartel: «S/ 20», no «S/ 20.00». Los céntimos de un precio son
 * obligatorios; los de un descuento redondo alargan el medallón. Con céntimos,
 * igual que `formatMoney`.
 */
export function formatMoneyRound(amount: number, currency: string, locale: MoneyLocale = 'es'): string {
  if (!Number.isInteger(amount)) return formatMoney(amount, currency, locale)
  try {
    return new Intl.NumberFormat(LOCALE_TAG[locale], {
      style: 'currency',
      currency: currency.trim().toUpperCase(),
      maximumFractionDigits: 0,
    }).format(sinCeroNegativo(amount, 0))
  } catch {
    return formatMoney(amount, currency, locale)
  }
}

/** Solo el símbolo de la moneda («S/», «$»), o vacío si Intl no la conoce. */
export function currencySymbol(currency: string, locale: MoneyLocale = 'es'): string {
  try {
    return (
      new Intl.NumberFormat(LOCALE_TAG[locale], { style: 'currency', currency: currency.trim().toUpperCase() })
        .formatToParts(0)
        .find((part) => part.type === 'currency')?.value ?? ''
    )
  } catch {
    return ''
  }
}

/** Importe en texto o raya cuando no hay importe (`null` de la base). */
export function formatMoneyOrDash(amount: string | number | null, currency: string, locale: MoneyLocale = 'es'): string {
  return amount === null ? NO_AMOUNT : formatMoney(amount, currency, locale)
}
