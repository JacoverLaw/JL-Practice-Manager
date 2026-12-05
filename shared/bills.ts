import { z } from 'zod'
import { PAY_METHODS } from './vendorPayments'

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
    category: z.string().trim().max(100).nullish().transform(v => v === undefined ? undefined : v || null)
  })).min(1, 'Add at least one line').max(50),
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
  feeCents: z.number().int().min(0).max(1_000_000).default(0)
})
export type BillPaymentInput = z.infer<typeof BillPaymentInput>

export const BankBillPaymentInput = z.object({
  bills: z.array(z.object({ billId: z.string().uuid(), amountCents: cents })).min(1, 'Choose a bill').max(50)
})

export const BillListQuery = z.object({
  /** open: not paid yet (accounts payable) · waiting: said to be paid, its bank line not matched yet */
  status: z.enum(['open', 'waiting', 'paid', 'void', 'all']).default('open'),
  /** Only this vendor's bills, for the history on their contact page. */
  vendorId: z.string().uuid().optional()
})

export interface OpenBill { id: string, vendorId: string, vendor: string, number: string | null, billedOn: string, dueOn: string | null, balanceCents: number, markedPaidOn?: string | null }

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
  return open.filter(b => b.balanceCents === -line.amountCents)
    .sort((a, b) => Number(!!b.markedPaidOn) - Number(!!a.markedPaidOn) || named(b) - named(a) || (a.dueOn ?? a.billedOn).localeCompare(b.dueOn ?? b.billedOn))
    .slice(0, 5)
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
  /** Copied from Clio: history only, never posted to the books. */
  fromClio: boolean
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
  if (e.fromClio) return 'This expense came from Clio. If it is not paid yet, record the payment from the Bank tab when the charge shows up there: open the line and choose "Pays a matter cost".'
  if (e.fromBank) return 'Paid and in the books: it was entered from a bank or card charge.'
  if (e.fromBillPayment) return 'Paid: this fee went out with a vendor payment.'
  return null
}
