import { z } from 'zod'

export const INVOICE_STATUSES = ['draft', 'issued', 'paid', 'void'] as const
export type InvoiceStatus = typeof INVOICE_STATUSES[number]

export const PAYMENT_METHODS = [
  { value: 'check', label: 'Check' },
  { value: 'ach', label: 'ACH' },
  { value: 'card', label: 'Card' },
  { value: 'wire', label: 'Wire' },
  { value: 'trust', label: 'From trust' },
  { value: 'other', label: 'Other' }
] as const

/** Days from the invoice date to the due date until Invoice settings says otherwise. */
export const DEFAULT_TERMS_DAYS = 30

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-01')
const cents = z.number().int().min(0).max(100_000_000)

export const InvoiceCreate = z.object({
  matterId: z.string().uuid(),
  /** Only work dated on or before this day is put on the draft. */
  through: isoDate.optional()
})

export const InvoiceUpdate = z.object({
  issuedOn: isoDate.nullable(),
  dueOn: isoDate.nullable(),
  notes: z.string().trim().max(4000).nullable(),
  discountCents: cents,
  discountNote: z.string().trim().max(200).nullable()
}).partial()

/** A line added by hand: an extra fee, or a credit when the amount is negative. */
export const InvoiceLineCreate = z.object({
  kind: z.enum(['flat_fee', 'adjustment']),
  description: z.string().trim().min(1, 'Describe the line').max(1000),
  amountCents: z.number().int().min(-100_000_000).max(100_000_000).refine(n => n !== 0, 'Enter an amount')
})

export const InvoiceLineUpdate = z.object({
  description: z.string().trim().max(4000),
  minutes: z.number().int().min(1).max(1440),
  rateCents: cents.nullable(),
  amountCents: z.number().int().min(-100_000_000).max(100_000_000)
}).partial()

export const PaymentInput = z.object({
  receivedOn: isoDate,
  amountCents: z.number().int().min(1).max(100_000_000),
  method: z.enum(['check', 'ach', 'card', 'wire', 'trust', 'other']),
  reference: z.string().trim().max(120).nullish(),
  notes: z.string().trim().max(1000).nullish()
})

/**
 * Subtotal, discount actually applied, credits actually applied, and total, from line amounts.
 * Credits (write-offs after issue) come off the total, so total less paid is what is owed.
 */
export function invoiceTotals(lineAmounts: number[], discountCents: number, creditCents = 0) {
  const subtotalCents = lineAmounts.reduce((n, a) => n + a, 0)
  const discount = Math.max(0, Math.min(discountCents, Math.max(0, subtotalCents)))
  const billed = Math.max(0, subtotalCents - discount)
  const credited = Math.max(0, Math.min(creditCents, billed))
  return { subtotalCents, discountCents: discount, creditedCents: credited, totalCents: billed - credited }
}

export const WriteOffInput = z.object({
  amountCents: z.number().int().min(1).max(100_000_000),
  reason: z.string().trim().min(1, 'Say why it is being written off').max(500)
})

export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** What to show for an invoice, taking the due date into account. */
export function invoiceState(inv: { status: InvoiceStatus, dueOn: string | null, totalCents: number, paidCents: number, sentAt?: string | Date | null }, today: string) {
  if (inv.status === 'draft') return { label: 'Draft', color: 'neutral' as const }
  if (inv.status === 'void') return { label: 'Void', color: 'neutral' as const }
  if (inv.status === 'paid') return { label: 'Paid', color: 'success' as const }
  if (inv.dueOn && inv.dueOn < today) return { label: 'Overdue', color: 'error' as const }
  if (inv.paidCents > 0) return { label: 'Part paid', color: 'warning' as const }
  // `sentAt` is null when the app knows the invoice was never emailed.
  if (inv.sentAt === null) return { label: 'Issued', color: 'info' as const }
  return { label: 'Sent', color: 'info' as const }
}

/**
 * How a payment divides between reimbursed costs and fees. Costs are repaid
 * first: the client's money covers what the firm laid out before it counts
 * as fee income.
 *
 * `costsDueCents` is the invoice's expense lines (never more than its total);
 * `costsAlreadyCents` is what earlier payments have already put toward them.
 */
export function splitPayment(amountCents: number, costsDueCents: number, costsAlreadyCents: number, advancedDueCents = 0) {
  const costCents = Math.max(0, Math.min(amountCents, costsDueCents - costsAlreadyCents))
  // Within the costs, what the firm advanced for the client is repaid before overhead passed on.
  const advanceCents = Math.max(0, Math.min(costCents, Math.min(advancedDueCents, costsDueCents) - costsAlreadyCents))
  return { costCents, feeCents: amountCents - costCents, advanceCents, passedOnCents: costCents - advanceCents }
}

/**
 * Where a cost on a matter belongs in the books. Money paid out for a client
 * who will repay it is an advance (an asset), not an expense of the firm; the
 * client's repayment then pays the advance down and neither touches profit.
 * Overhead passed on (a soft cost) and costs the firm absorbs are expenses.
 */
export function clientCostAccount(cost: { kind: 'hard' | 'soft', billable: boolean }) {
  return cost.kind === 'hard' && cost.billable ? 'client_costs_advanced' as const : 'client_costs_paid' as const
}
