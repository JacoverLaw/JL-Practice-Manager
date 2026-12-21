/**
 * Vendor invoices in other currencies. The books stay in US dollars: a bill
 * in yen or euros keeps what the invoice says in that currency next to its
 * dollar amount, which is an estimate at a rate until it is paid and then
 * what the payment actually cost.
 */

/** Currencies offered on an expense, most likely first. Any other ISO code can be typed. */
export const CURRENCIES = [
  { code: 'USD', name: 'US dollar' },
  { code: 'EUR', name: 'Euro' },
  { code: 'GBP', name: 'British pound' },
  { code: 'JPY', name: 'Japanese yen' },
  { code: 'CNY', name: 'Chinese yuan' },
  { code: 'HKD', name: 'Hong Kong dollar' },
  { code: 'TWD', name: 'New Taiwan dollar' },
  { code: 'KRW', name: 'South Korean won' },
  { code: 'CAD', name: 'Canadian dollar' },
  { code: 'AUD', name: 'Australian dollar' },
  { code: 'NZD', name: 'New Zealand dollar' },
  { code: 'CHF', name: 'Swiss franc' },
  { code: 'SEK', name: 'Swedish krona' },
  { code: 'NOK', name: 'Norwegian krone' },
  { code: 'DKK', name: 'Danish krone' },
  { code: 'PLN', name: 'Polish zloty' },
  { code: 'CZK', name: 'Czech koruna' },
  { code: 'TRY', name: 'Turkish lira' },
  { code: 'ILS', name: 'Israeli shekel' },
  { code: 'AED', name: 'UAE dirham' },
  { code: 'INR', name: 'Indian rupee' },
  { code: 'SGD', name: 'Singapore dollar' },
  { code: 'THB', name: 'Thai baht' },
  { code: 'MYR', name: 'Malaysian ringgit' },
  { code: 'IDR', name: 'Indonesian rupiah' },
  { code: 'PHP', name: 'Philippine peso' },
  { code: 'VND', name: 'Vietnamese dong' },
  { code: 'MXN', name: 'Mexican peso' },
  { code: 'BRL', name: 'Brazilian real' },
  { code: 'ARS', name: 'Argentine peso' },
  { code: 'CLP', name: 'Chilean peso' },
  { code: 'COP', name: 'Colombian peso' },
  { code: 'ZAR', name: 'South African rand' }
] as const

export const CURRENCY_ITEMS: { label: string, value: string }[] = CURRENCIES.map(c => ({ label: `${c.code} · ${c.name}`, value: c.code }))

/** Digits after the decimal point the currency uses (yen and won have none). */
export function currencyDigits(code: string) {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits ?? 2
  }
  catch {
    return 2
  }
}

/** An amount in its own currency, the way the invoice would show it: ¥83,600, €1,250.00. */
export function formatForeign(amount: number | string | null | undefined, code: string) {
  const n = Number(amount ?? 0)
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' }).format(n)
  }
  catch {
    return `${n.toFixed(2)} ${code}`
  }
}

/** A number as typed from a foreign invoice: commas as thousands, a dot for decimals. Null when it is not a number. */
export function parseForeign(v: string | number | null | undefined, code = 'USD'): number | null {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[^0-9.]/g, ''))
  if (!Number.isFinite(n) || n <= 0) return null
  const f = 10 ** Math.min(currencyDigits(code), 2)
  return Math.round(n * f) / f
}

/** Dollars, in cents, for an amount in another currency at a rate (dollars for one unit). */
export function toUsdCents(amount: number, rate: number) {
  return Math.round(amount * rate * 100)
}

/** The rate a payment actually came to: dollars paid for one unit of the invoice's currency. */
export function rateFrom(usdCents: number, foreignAmount: number) {
  return foreignAmount > 0 ? Math.round((usdCents / 100 / foreignAmount) * 1e8) / 1e8 : 0
}

/**
 * Dollars for each line of a bill in another currency, adding up to the total
 * exactly: each line at the rate, with any rounding left over on the largest.
 */
export function usdLines(foreign: number[], rate: number, totalCents = toUsdCents(foreign.reduce((n, a) => n + a, 0), rate)) {
  const out = foreign.map(a => toUsdCents(a, rate))
  if (!out.length) return out
  const largest = foreign.reduce((best, a, i) => a > foreign[best]! ? i : best, 0)
  out[largest]! += totalCents - out.reduce((n, a) => n + a, 0)
  return out
}

/**
 * How far off a bank amount can be from a foreign bill's estimate and still
 * be suggested as its payment: rates move and banks charge on the way.
 */
export const FOREIGN_MATCH_SPREAD = 0.1

export function closeToEstimate(paidCents: number, estimateCents: number) {
  return estimateCents > 0 && Math.abs(paidCents - estimateCents) <= estimateCents * FOREIGN_MATCH_SPREAD
}
