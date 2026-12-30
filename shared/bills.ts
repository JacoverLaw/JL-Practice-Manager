import { z } from 'zod'
import { PAY_METHODS } from './vendorPayments'
import { closeToEstimate } from './currency'

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-01-15')
const cents = z.number().int().min(1, 'Enter an amount').max(100_000_000)

export const BillInput = z.object({
  vendorId: z.string().uuid('Choose a vendor'),
  number: z.string().trim().max(80).nullish().transform(v => v || null),
  billedOn: isoDate,
  dueOn: isoDate.nullish().transform(v => v || null),
  memo: z.string().trim().max(2000).nullish().transform(v => v || null),
  lines: z.array(z.object({
    accountId: z.string().uuid('Choose an account for every line'),
    description: z.string().trim().max(500).default(''),
    amountCents: cents,
    /** Set when the line is a cost for a client's matter. */
    matterId: z.string().uuid().nullish().transform(v => v || null),
    /** A cost on a matter the client repays (the usual case), or one the firm absorbs. */
    billable: z.boolean().optional(),
    /** Left out when changing a line: the matter cost keeps its own. */
    category: z.string().trim().max(100).nullish().transform(v => v === undefined ? undefined : v || null),
    /** On a bill in another currency: the line in that currency. Its dollars are worked out from the rate. */
    foreignAmount: z.number().positive().max(10_000_000_000).nullish().transform(v => v ?? null)
  })).min(1, 'Add at least one line').max(50),
  /** The currency of the vendor's invoice. In anything but USD, each line gives its amount in it and `rate` turns it into dollars. */
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Choose a currency').default('USD'),
  /** Dollars for one unit of that currency: an estimate until it is paid. */
  rate: z.number().positive('Enter the exchange rate').max(100_000).nullish().transform(v => v ?? null),
  /**
   * Already paid: from a bank account or card (it then waits for that line on
   * the Bank tab, and posts nothing until matched), or by the owner personally
   * (null; posted at once as owed back to them). Left out: not paid yet.
   */
  paid: z.object({
    on: isoDate,
    from: z.string().uuid().nullable()
  }).nullish().transform(v => v ?? null),
  /** Receipts or invoices uploaded before it was saved. */
  fileIds: z.array(z.string().uuid()).max(20).default([])
}).superRefine((v, ctx) => {
  if (v.currency === 'USD') return
  if (!v.rate) ctx.addIssue({ code: 'custom', path: ['rate'], message: `Enter the exchange rate for ${v.currency}` })
  if (v.lines.some(l => !l.foreignAmount)) ctx.addIssue({ code: 'custom', path: ['lines'], message: `Enter every amount in ${v.currency}` })
})
export type BillInput = z.infer<typeof BillInput>

export const BillPaymentInput = z.object({
  paidOn: isoDate,
  amountCents: cents,
  /** The operating account or the credit card it was paid from. */
  bankAccountId: z.string().uuid('Choose what it was paid from').nullable(),
  reference: z.string().trim().max(120).nullish().transform(v => v || null),
  /** How it was sent (ACH, wire, check...). Optional for payments found in the bank feed. */
  method: z.enum(PAY_METHODS).nullish().transform(v => v ?? null),
  /** The bank's charge for sending it, on top of the amount. */
  feeCents: z.number().int().min(0).max(1_000_000).default(0),
  /**
   * A bill in another currency, paid in full: the dollars paid are what the
   * invoice cost, so the bill is changed to that amount first.
   */
  settle: z.boolean().default(false)
})
export type BillPaymentInput = z.infer<typeof BillPaymentInput>

/** One payment that covers several bills, recorded from the Accounts payable tab. */
export const PayBillsInput = BillPaymentInput.omit({ amountCents: true, settle: true }).extend({
  bills: z.array(z.object({ billId: z.string().uuid(), amountCents: cents, settle: z.boolean().default(false) })).min(1, 'Choose the expenses this pays').max(50)
})
export type PayBillsInput = z.infer<typeof PayBillsInput>

/** Several bills said to be paid with one payment that has not reached the bank feed yet. */
export const MarkBillsPaidInput = z.object({
  billIds: z.array(z.string().uuid()).min(1, 'Choose the expenses').max(50),
  on: isoDate,
  /** The operating account or card it was paid from. */
  from: z.string().uuid('Choose what it was paid from')
})
export type MarkBillsPaidInput = z.infer<typeof MarkBillsPaidInput>

/**
 * Divides an amount (a fee for one payment of several bills) in proportion
 * to the weights, in whole cents that always add up to the amount.
 */
export function splitByWeight(totalCents: number, weights: number[]): number[] {
  const sum = weights.reduce((n, w) => n + w, 0)
  if (!weights.length) return []
  if (sum <= 0) return weights.map((_, i) => i === 0 ? totalCents : 0)
  const raw = weights.map(w => totalCents * w / sum)
  const out = raw.map(Math.floor)
  let left = totalCents - out.reduce((n, v) => n + v, 0)
  const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac || a.i - b.i)
  for (const { i } of order) {
    if (left <= 0) break
    out[i]!++
    left--
  }
  return out
}

export const BankBillPaymentInput = z.object({
  /** `settle`: a bill in another currency that this pays in full, changed to the dollars paid. */
  bills: z.array(z.object({ billId: z.string().uuid(), amountCents: cents, settle: z.boolean().default(false) })).min(1, 'Choose a bill').max(50)
})

export const BillListQuery = z.object({
  /** open: not paid yet (accounts payable) · waiting: said to be paid, its bank line not matched yet */
  status: z.enum(['open', 'waiting', 'paid', 'void', 'all']).default('open'),
  /** Only this vendor's bills, for the history on their contact page. */
  vendorId: z.string().uuid().optional()
})

export interface OpenBill {
  id: string, vendorId: string, vendor: string, number: string | null, billedOn: string, dueOn: string | null, balanceCents: number, markedPaidOn?: string | null, markedPaidFrom?: string | null
  /** A bill in another currency with nothing paid yet: its dollars are an estimate, and the payment can differ. */
  currency?: string, foreignTotal?: string | null, paidCents?: number
}

/** A foreign-currency bill whose dollar amount is still an estimate: whatever pays it in full sets its real cost. */
export function estimated(b: { currency?: string, paidCents?: number }) {
  return !!b.currency && b.currency !== 'USD' && !b.paidCents
}

const FILLER = ['inc', 'llc', 'corp', 'company', 'group', 'the', 'and', 'services', 'service']

/**
 * Unpaid bills a withdrawal or card charge could be paying: those whose
 * balance is exactly the amount, with vendors named in the bank's description
 * first, then the one due soonest.
 */
export function billSuggestions(line: { amountCents: number, description: string }, open: OpenBill[]): OpenBill[] {
  if (line.amountCents >= 0) return []
  const text = line.description.toLowerCase()
  const named = (b: OpenBill) => {
    const words = b.vendor.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4 && !FILLER.includes(w))
    return words.some(w => text.includes(w)) ? 1 : 0
  }
  // One already marked paid is most likely the very charge, so it comes first.
  // A bill in another currency is close enough when the dollars are near its estimate
  // and the line names its vendor or it was marked paid, so a stranger's charge is not offered.
  const exact = (b: OpenBill) => b.balanceCents === -line.amountCents ? 1 : 0
  return open.filter(b => exact(b) || (estimated(b) && (named(b) || b.markedPaidOn) && closeToEstimate(-line.amountCents, b.balanceCents)))
    .sort((a, b) => exact(b) - exact(a) || Number(!!b.markedPaidOn) - Number(!!a.markedPaidOn) || named(b) - named(a) || (a.dueOn ?? a.billedOn).localeCompare(b.dueOn ?? b.billedOn))
    .slice(0, 5)
}

/** Most bills of one vendor looked at when searching for a set that adds up to a payment. */
const SET_SEARCH_MAX = 16

/**
 * Several unpaid bills one withdrawal or card charge could be paying all
 * together: first bills marked paid on the same day from this account, then
 * bills of one vendor (named in the bank's description first) whose balances
 * add up to the amount, oldest due first. Null when one bill alone fits, or
 * nothing does.
 */
export function billSetSuggestion(line: { amountCents: number, description: string, bankAccountId?: string }, open: OpenBill[]): OpenBill[] | null {
  if (line.amountCents >= 0) return null
  const total = -line.amountCents
  if (open.some(b => b.balanceCents === total)) return null
  const due = (b: OpenBill) => b.dueOn ?? b.billedOn
  const byDue = (a: OpenBill, b: OpenBill) => due(a).localeCompare(due(b))

  // Marked paid together: one day, one account.
  const marked = new Map<string, OpenBill[]>()
  for (const b of open) {
    if (!b.markedPaidOn || (line.bankAccountId && b.markedPaidFrom && b.markedPaidFrom !== line.bankAccountId)) continue
    const key = `${b.markedPaidOn}|${b.markedPaidFrom ?? ''}`
    marked.set(key, [...(marked.get(key) ?? []), b])
  }
  for (const set of marked.values()) {
    if (set.length > 1 && set.reduce((n, b) => n + b.balanceCents, 0) === total) return [...set].sort(byDue)
  }

  // One vendor's bills that add up.
  const text = line.description.toLowerCase()
  const named = (vendor: string) => vendor.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4 && !FILLER.includes(w)).some(w => text.includes(w))
  const vendors = new Map<string, OpenBill[]>()
  for (const b of open) vendors.set(b.vendorId, [...(vendors.get(b.vendorId) ?? []), b])
  const ranked = [...vendors.values()]
    .filter(bs => bs.length > 1 && bs.reduce((n, b) => n + b.balanceCents, 0) >= total)
    .sort((a, b) => Number(named(b[0]!.vendor)) - Number(named(a[0]!.vendor)))
  for (const bs of ranked) {
    const sorted = [...bs].sort(byDue).slice(0, SET_SEARCH_MAX)
    const found = subsetAddingTo(sorted.map(b => b.balanceCents), total)
    if (found && found.length > 1) return found.map(i => sorted[i]!)
  }
  return null
}

/** Positions of the first set of amounts, taken earliest first, that add up to the total exactly. */
function subsetAddingTo(amounts: number[], total: number): number[] | null {
  const pick: number[] = []
  const walk = (from: number, left: number): boolean => {
    if (left === 0) return true
    for (let i = from; i < amounts.length; i++) {
      if (amounts[i]! > left) continue
      pick.push(i)
      if (walk(i + 1, left - amounts[i]!)) return true
      pick.pop()
    }
    return false
  }
  return walk(0, total) ? pick : null
}

/** A hard cost on a matter that no payment is tied to yet, such as one brought over from Clio. */
export interface UnpaidCost { id: string, matterId: string, matter: string, incurredOn: string, amountCents: number, description: string, vendor: string | null, billable: boolean, fromClio: boolean }

/**
 * Matter costs a withdrawal or card charge could be paying: the same amount,
 * the vendor named in the bank's description first, then the nearest date.
 */
export function costSuggestions(line: { amountCents: number, description: string, postedOn: string }, open: UnpaidCost[]): UnpaidCost[] {
  if (line.amountCents >= 0) return []
  const text = line.description.toLowerCase()
  const named = (c: UnpaidCost) => (c.vendor ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4 && !FILLER.includes(w)).some(w => text.includes(w)) ? 1 : 0
  const gap = (c: UnpaidCost) => Math.abs(Date.parse(c.incurredOn) - Date.parse(line.postedOn))
  return open.filter(c => c.amountCents === -line.amountCents)
    .sort((a, b) => named(b) - named(a) || gap(a) - gap(b))
    .slice(0, 5)
}

/** Days a cost marked paid can wait for its bank line before it is flagged. */
export const WAITING_DAYS = 10

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

/** Where an expense owed to a vendor stands, in a word. */
export function billState(bill: { status: string, dueOn: string | null, paidCents: number, scheduledOn?: string | null, markedPaidOn?: string | null }, today: string) {
  if (bill.status === 'void') return { label: 'Deleted', color: 'neutral' as const }
  if (bill.status === 'paid') return { label: 'Paid', color: 'success' as const }
  if (bill.markedPaidOn) {
    return addDays(bill.markedPaidOn, WAITING_DAYS) < today
      ? { label: 'Not at the bank yet', color: 'error' as const }
      : { label: 'Waiting for the bank', color: 'neutral' as const }
  }
  // Still unpaid in the books until BILL takes the money.
  if (bill.scheduledOn) return { label: 'Scheduled at BILL', color: 'primary' as const }
  if (bill.dueOn && bill.dueOn < today) return { label: 'Overdue', color: 'error' as const }
  if (bill.paidCents > 0) return { label: 'Part paid', color: 'warning' as const }
  return { label: 'Unpaid', color: 'info' as const }
}

/**
 * How a payment divides across a bill's lines. Lines are paid off in order,
 * so the parts always add up to the payment and never exceed a line.
 * `alreadyCents` is what earlier payments covered.
 */
export function splitBillPayment(lineAmounts: number[], alreadyCents: number, amountCents: number): number[] {
  let start = 0
  return lineAmounts.map((a) => {
    const from = Math.max(start, alreadyCents)
    const to = Math.min(start + a, alreadyCents + amountCents)
    start += a
    return Math.max(0, to - from)
  })
}

/** What decides whether an existing expense can still be made a bill to pay. */
export interface ExpenseBillFacts {
  /** Where its bill stands, if it is already on one. */
  billStatus: 'open' | 'waiting' | 'paid' | null
  /** Entered from a bank or card line on the Bank tab, so the money has already gone out. */
  fromBank: boolean
  /** A fee that came with a vendor payment, so it was paid with that payment. */
  fromBillPayment: boolean
}

/**
 * Why an existing expense cannot become a bill to pay, or null when it can.
 * The main risk is counting a cost twice: a bill posts its cost when it is
 * paid, so an expense whose money has already gone out must not get one.
 */
export function expenseBillBlock(e: ExpenseBillFacts): string | null {
  if (e.billStatus) return 'This expense is already in accounts payable.'
  if (e.fromBank) return 'Paid and in the books: it was entered from a bank or card charge.'
  if (e.fromBillPayment) return 'Paid: this fee went out with a vendor payment.'
  return null
}

/** Costs copied from Clio that the firm still owes the vendor for, made into bills to pay together. */
export const ClioCostBills = z.object({
  costs: z.array(z.object({
    expenseId: z.string().uuid(),
    /** Only for a cost that came across without a vendor. */
    vendorId: z.string().uuid().nullish().transform(v => v || null),
    number: z.string().trim().max(80).nullish().transform(v => v || null),
    dueOn: isoDate.nullish().transform(v => v || null)
  })).min(1, 'Tick at least one cost').max(200)
}).refine(v => new Set(v.costs.map(c => c.expenseId)).size === v.costs.length, 'The same cost was ticked twice.')

export interface ClioCostToBill {
  id: string
  incurredOn: string
  amountCents: number
  description: string
  matter: string
  vendorId: string | null
  vendor: string | null
  /** The client has already been invoiced for it. */
  invoiced: boolean
  /** An expense entered here by hand from the same vendor for the same amount: probably the same invoice. */
  sameAsBill: { id: string, number: string | null, billedOn: string } | null
}
