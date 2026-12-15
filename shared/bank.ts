import { z } from 'zod'

export interface BankRow {
  postedOn: string
  description: string
  /** Negative is money out, positive is money in. */
  amountCents: number
  checkNumber: string | null
  bankType: string | null
  /** Tells this line apart from every other in its account, including an identical one on the same day. */
  key: string
}
export interface BankFile {
  rows: BankRow[]
  /** Lines that could not be read, with the line number in the file. */
  skipped: { line: number, reason: string }[]
  columns: { date: string, description: string, amount: string }
}

/** Splits CSV text into rows of cells, honouring quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const src = text.replace(/^﻿/, '')
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"'
        i++
      }
      else if (ch === '"') quoted = false
      else cell += ch
    }
    else if (ch === '"') quoted = true
    else if (ch === ',') {
      row.push(cell)
      cell = ''
    }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    }
    else cell += ch
  }
  if (cell !== '' || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows.filter(r => r.some(c => c.trim() !== ''))
}

export function parseDate(value: string): string | null {
  const v = value.trim()
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(v)
  let y: number, mo: number, d: number
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  else {
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(v)
    if (!m) return null
    ;[mo, d, y] = [Number(m[1]), Number(m[2]), Number(m[3])]
    if (y < 100) y += 2000
  }
  const date = new Date(Date.UTC(y, mo - 1, d))
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null
  return date.toISOString().slice(0, 10)
}

export function parseAmount(value: string): number | null {
  let v = value.trim()
  if (!v) return null
  const negative = /^\(.*\)$/.test(v) || v.startsWith('-')
  v = v.replace(/[()$,\s+-]/g, '')
  if (!/^\d*(\.\d{1,2})?$/.test(v) || v === '' || v === '.') return null
  const [whole = '0', frac = ''] = v.split('.')
  const cents = Number(whole || '0') * 100 + Number(frac.padEnd(2, '0'))
  return negative ? -cents : cents
}

const find = (headers: string[], names: string[]) => {
  for (const n of names) {
    const i = headers.indexOf(n)
    if (i >= 0) return i
  }
  return -1
}

/**
 * Reads a transactions file downloaded from the bank. Works from the column
 * headings rather than their order, so it reads Chase's checking and credit
 * card files and most other banks' as well. `flip` reverses every sign, for a
 * card file that lists charges as positive numbers.
 */
export function parseBankFile(text: string, options: { flip?: boolean } = {}): BankFile {
  const table = parseCsv(text)
  const headerAt = table.findIndex(r => r.some(c => /amount|debit/i.test(c)) && r.some(c => /date/i.test(c)))
  if (headerAt < 0) throw new Error('This does not look like a transactions file: no row with date and amount headings was found.')
  const headers = table[headerAt]!.map(h => h.trim().toLowerCase())
  const dateCol = find(headers, ['posting date', 'post date', 'posted date', 'date', 'transaction date', 'trans. date'])
  const descCol = find(headers, ['description', 'payee', 'name', 'memo'])
  const amountCol = find(headers, ['amount'])
  const debitCol = find(headers, ['debit', 'withdrawals', 'withdrawal'])
  const creditCol = find(headers, ['credit', 'deposits', 'deposit'])
  const checkCol = find(headers, ['check or slip #', 'check number', 'check #', 'check'])
  const typeCol = find(headers, ['type', 'details'])
  if (dateCol < 0) throw new Error('No date column was found in this file.')
  if (descCol < 0) throw new Error('No description column was found in this file.')
  if (amountCol < 0 && (debitCol < 0 || creditCol < 0)) throw new Error('No amount column was found in this file.')

  const rows: BankRow[] = []
  const skipped: BankFile['skipped'] = []
  const seen = new Map<string, number>()
  table.slice(headerAt + 1).forEach((cells, i) => {
    const line = headerAt + i + 2
    const postedOn = parseDate(cells[dateCol] ?? '')
    if (!postedOn) return void skipped.push({ line, reason: `Could not read the date "${(cells[dateCol] ?? '').trim()}"` })
    let amountCents: number | null
    if (amountCol >= 0) amountCents = parseAmount(cells[amountCol] ?? '')
    else {
      const debit = parseAmount(cells[debitCol] ?? '')
      const credit = parseAmount(cells[creditCol] ?? '')
      amountCents = debit === null && credit === null ? null : Math.abs(credit ?? 0) - Math.abs(debit ?? 0)
    }
    if (amountCents === null) return void skipped.push({ line, reason: 'Could not read the amount' })
    if (amountCents === 0) return void skipped.push({ line, reason: 'The amount is zero' })
    if (options.flip) amountCents = -amountCents
    const description = (cells[descCol] ?? '').replace(/\s+/g, ' ').trim() || '(no description)'
    const base = `${postedOn}|${amountCents}|${description.toLowerCase()}`
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    rows.push({
      postedOn, description, amountCents,
      checkNumber: checkCol >= 0 ? (cells[checkCol] ?? '').trim() || null : null,
      bankType: typeCol >= 0 ? (cells[typeCol] ?? '').trim() || null : null,
      key: `${base}|${n}`
    })
  })
  return {
    rows, skipped,
    columns: { date: table[headerAt]![dateCol]!.trim(), description: table[headerAt]![descCol]!.trim(), amount: amountCol >= 0 ? table[headerAt]![amountCol]!.trim() : 'Debit and Credit' }
  }
}

export const BankImportInput = z.object({
  fileName: z.string().max(300).default(''),
  text: z.string().min(1).max(5_000_000),
  flip: z.boolean().default(false),
  /** Read the file and report what it holds without saving anything. */
  preview: z.boolean().default(false)
})

export const BankCategorizeInput = z.object({
  splits: z.array(z.object({
    accountId: z.string().uuid(),
    amountCents: z.number().int().min(1).max(100_000_000_00)
  })).min(1, 'Choose an account').max(50),
  note: z.string().trim().max(300).nullish(),
  /** Who was paid (or who paid): a contact. */
  payeeId: z.string().uuid().nullish(),
  /** Also put the charge on a matter as a client cost, so it is billed on the next invoice. Money out, one account only. */
  matterExpense: z.object({ matterId: z.string().uuid(), description: z.string().trim().max(300).nullish() }).nullish(),
  /** Or: this line paid a hard cost already on a matter (such as one brought over from Clio). Links it; no second cost is made. */
  paysExpenseId: z.string().uuid().nullish(),
  /** Also suggest this account whenever a description contains this text. */
  remember: z.string().trim().min(3, 'Use at least three characters').max(120).nullish()
})

export const BankMatchInput = z.object({ lineIds: z.array(z.string().uuid()).min(1).max(100) })
export const BankAcceptInput = z.object({ ids: z.array(z.string().uuid()).min(1).max(2000) })

export const BankListQuery = z.object({
  bankAccountId: z.string().uuid(),
  status: z.enum(['new', 'done', 'ignored']).default('new'),
  limit: z.coerce.number().int().min(1).max(5000).default(1000)
})

/** A short, stable piece of a bank description to build a rule from: the leading words, without trailing numbers. */
export function ruleTextFrom(description: string): string {
  const words = description.replace(/[#*]/g, ' ').split(/\s+/).filter(Boolean)
  const kept: string[] = []
  for (const w of words) {
    if (/\d{4,}/.test(w) || /^\d{1,2}\/\d{1,2}/.test(w)) break
    kept.push(w)
    if (kept.length === 3) break
  }
  return (kept.join(' ') || description).slice(0, 60).trim()
}

const KEEP_UPPER = new Set(['LLC', 'LLP', 'PLLC', 'PC', 'PA', 'USPTO', 'IRS', 'ATM', 'ACH', 'UPS', 'USPS', 'IOLTA', 'IL', 'USA', 'AT&T', 'IBM', 'ADP', 'TTAB', 'WIPO'])
const NOISE = /^(?:orig co name:|online (?:payment|transfer)(?: \d+)? (?:to|from) |(?:pos |recurring )?(?:debit|credit) card (?:purchase|payment) |pos (?:debit|purchase) |checkcard \d* ?|ach (?:debit|credit|pmt) |payment to |zelle payment (?:to|from) |sq \*|tst\* ?|paypal \*|pp\*)/i

/**
 * A readable name for a bank line, worked out from the bank's description:
 * the leading boilerplate, reference numbers, phone numbers and the trailing
 * city and state are dropped, and the rest is put in ordinary capitals. It is
 * only for reading. Rules and matching still use the bank's own text.
 */
export function bankDisplayName(description: string): string {
  let s = description.trim()
  for (let i = 0; i < 3 && NOISE.test(s); i++) s = s.replace(NOISE, '')
  // Chase's ACH lines carry the name first, then labelled fields.
  s = s.split(/\s+(?:orig id|desc date|co entry descr|sec|trace#|eed|ind id|ind name|trn|ppd id|web id|ccd id)\s*:/i)[0]!
  const words = s.replace(/[*#]/g, ' ').split(/\s+/).filter(Boolean)
  const kept: string[] = []
  for (const w of words) {
    // A reference number, a phone number or a date ends the name.
    if (/\d{4,}/.test(w) || /^\d{3}-\d{3}-\d{4}$/.test(w) || /^\d{1,2}\/\d{1,2}/.test(w)) {
      if (kept.length) break
      continue
    }
    kept.push(w)
    if (kept.length === 5) break
  }
  // A trailing two-letter state code is where the merchant is, not who.
  if (kept.length > 1 && /^[A-Z]{2}$/.test(kept.at(-1)!) && !KEEP_UPPER.has(kept.at(-1)!)) kept.pop()
  const name = kept.map((w) => {
    const up = w.toUpperCase()
    if (KEEP_UPPER.has(up)) return up
    if (/\d/.test(w)) return w
    return w.length <= 1 ? up : up[0] + w.slice(1).toLowerCase()
  }).join(' ')
  return name || description.trim()
}

/** Lines with the same key look like the same payee, so one choice can be offered for all of them. */
export function bankGroupKey(line: { description: string, amountCents: number }): string {
  return `${line.amountCents > 0 ? 'in' : 'out'}:${ruleTextFrom(line.description).toLowerCase()}`
}

export const BankReconcileInput = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the statement date'),
  /** As printed on the statement: the ending balance, or for a card the amount owed. */
  balanceCents: z.coerce.number().int().min(-100_000_000_00).max(100_000_000_00)
})

/** One thing that explains a gap between the statement and the books. `amountCents` is as the bank sees it: positive is money in. */
export interface ReconcileItem { date: string, label: string, amountCents: number, kind: 'books_only' | 'bank_only' }
export interface BankReconcileView {
  date: string
  kind: string
  statementCents: number
  /** The balance in the books on that date (for a card, the amount owed). */
  booksCents: number
  /** What the statement should say once the items below are allowed for. */
  expectedCents: number
  differenceCents: number
  agrees: boolean
  items: ReconcileItem[]
  /** Bank lines still waiting for review on or before the date; these are the usual cause of a difference. */
  toReview: number
}

export const BankInvoicePaymentInput = z.object({
  invoices: z.array(z.object({
    invoiceId: z.string().uuid(),
    amountCents: z.number().int().min(1).max(100_000_000),
    /** What is left owing on the invoice after this payment, to be written off. It must be the whole rest of the balance. */
    writeOffCents: z.number().int().min(1).max(100_000_000).nullish()
  })).min(1, 'Choose an invoice').max(50),
  method: z.enum(['check', 'ach', 'card', 'wire', 'other']),
  reference: z.string().trim().max(120).nullish(),
  /** Why the shortfall is written off, kept on each write-off. */
  writeOffReason: z.string().trim().max(500).nullish()
})

/** How a deposit most likely arrived, read from what the bank calls it. */
export function guessPaymentMethod(description: string, bankType?: string | null): 'check' | 'ach' | 'card' | 'wire' | 'other' {
  const text = `${bankType ?? ''} ${description}`.toLowerCase()
  if (/wire/.test(text)) return 'wire'
  if (/stripe|square|merchant|bankcard|bnkcd|card settlement|lawpay|affinipay/.test(text)) return 'card'
  if (/check|remote online deposit|mobile deposit|atm deposit/.test(text)) return 'check'
  if (/ach|zelle|orig co name|direct dep|quickpay/.test(text)) return 'ach'
  return 'other'
}

export interface OpenInvoice { id: string, number: string | null, client: string, matter: string, issuedOn: string | null, balanceCents: number }

/**
 * Unpaid invoices a deposit could be paying: those whose balance is exactly
 * the deposit, with the ones whose client is named in the bank's description first.
 */
export function invoiceSuggestions(line: { amountCents: number, description: string }, open: OpenInvoice[]): OpenInvoice[] {
  if (line.amountCents <= 0) return []
  const text = line.description.toLowerCase()
  const named = (i: OpenInvoice) => {
    const words = i.client.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4 && !['inc', 'llc', 'corp', 'company', 'group', 'the'].includes(w))
    return words.some(w => text.includes(w)) ? 1 : 0
  }
  return open.filter(i => i.balanceCents === line.amountCents)
    .sort((a, b) => named(b) - named(a) || (a.issuedOn ?? '').localeCompare(b.issuedOn ?? ''))
    .slice(0, 5)
}

export const RULE_TEXT_MATCHES = [
  { value: 'contains', label: 'contains' },
  { value: 'starts', label: 'starts with' },
  { value: 'exact', label: 'is exactly' }
] as const
export const RULE_DIRECTIONS = [
  { value: 'any', label: 'Money in or out' },
  { value: 'out', label: 'Money out' },
  { value: 'in', label: 'Money in' }
] as const

/** A bank rule as the editor sends it. Amounts are in cents and ignore the sign. */
export const BankRuleInput = z.object({
  contains: z.string().trim().max(200),
  textMatch: z.enum(['contains', 'starts', 'exact']).default('contains'),
  direction: z.enum(['any', 'in', 'out']).default('any'),
  minCents: z.number().int().min(0).nullable().default(null),
  maxCents: z.number().int().min(0).nullable().default(null),
  bankAccountId: z.string().uuid().nullable().default(null),
  accountId: z.string().uuid({ message: 'Choose the account to suggest' }),
  payeeId: z.string().uuid().nullable().default(null),
  active: z.boolean().default(true)
}).refine(r => r.contains !== '' || r.minCents != null || r.maxCents != null, { message: 'Give some text to look for, or an amount range', path: ['contains'] })
  .refine(r => r.minCents == null || r.maxCents == null || r.minCents <= r.maxCents, { message: 'The lowest amount is more than the highest', path: ['maxCents'] })
export type BankRuleInput = z.infer<typeof BankRuleInput>

/** The rule's conditions in words, such as "Money out · description contains "adobe" · $20.00 to $30.00 · on Chase checking". */
export function describeRule(r: { contains: string, textMatch: string, direction: string, minCents: number | null, maxCents: number | null, bankAccount?: string | null }, money: (c: number) => string): string {
  const parts: string[] = []
  if (r.direction !== 'any') parts.push(r.direction === 'out' ? 'Money out' : 'Money in')
  if (r.contains.trim()) parts.push(`description ${RULE_TEXT_MATCHES.find(m => m.value === r.textMatch)?.label ?? 'contains'} "${r.contains.trim()}"`)
  if (r.minCents != null && r.maxCents != null) parts.push(r.minCents === r.maxCents ? `exactly ${money(r.minCents)}` : `${money(r.minCents)} to ${money(r.maxCents)}`)
  else if (r.minCents != null) parts.push(`${money(r.minCents)} or more`)
  else if (r.maxCents != null) parts.push(`up to ${money(r.maxCents)}`)
  if (r.bankAccount) parts.push(`on ${r.bankAccount}`)
  const text = parts.join(' · ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** A read-only look at an invoice, vendor expense, matter cost or books entry, from the Bank tab. */
export interface BankPreview {
  kind: 'invoice' | 'bill' | 'cost' | 'entry'
  title: string
  subtitle: string
  amountCents: number
  facts: { label: string, value: string, strong?: boolean }[]
  tables: { title: string, columns: string[], rows: string[][] }[]
  files: { id: string, fileName: string, contentType: string }[]
  /** The invoice itself, to show beside the facts. */
  pdfUrl: string | null
  /** Where the full record lives in the app. */
  openUrl: string | null
}
