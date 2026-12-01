import { z } from 'zod'

/** How trust money came in or went out. */
export const TRUST_METHODS = [
  { value: 'check', label: 'Check' },
  { value: 'wire', label: 'Wire' },
  { value: 'ach', label: 'ACH' },
  { value: 'cash', label: 'Cash' },
  { value: 'other', label: 'Other' }
] as const

export const TRUST_KIND_LABEL: Record<string, string> = {
  deposit: 'Deposit',
  disbursement: 'Disbursement',
  invoice_payment: 'Invoice payment',
  reversal: 'Reversal'
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-01')

/** A deposit into trust or a payment out of it, entered by hand. The amount is always positive. */
export const TrustEntryInput = z.object({
  matterId: z.string().uuid(),
  kind: z.enum(['deposit', 'disbursement']),
  date: isoDate,
  amountCents: z.number().int().min(1).max(10_000_000_00),
  party: z.string().trim().min(1, 'Say who the money came from or went to').max(200),
  method: z.enum(['check', 'wire', 'ach', 'cash', 'other']),
  reference: z.string().trim().max(120).nullish(),
  memo: z.string().trim().min(1, 'Say what the money is for').max(1000)
})

export const TrustReverseInput = z.object({
  reason: z.string().trim().min(1, 'Say why this is being reversed').max(500)
})

export const TrustListQuery = z.object({
  matterId: z.string().uuid().optional(),
  clientId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(500)
})

export const ReconciliationCreate = z.object({
  statementDate: isoDate,
  statementBalanceCents: z.number().int().min(0).max(100_000_000_00)
})

export const ReconciliationUpdate = z.object({
  statementDate: isoDate,
  statementBalanceCents: z.number().int().min(0).max(100_000_000_00),
  notes: z.string().trim().max(2000).nullable(),
  /** Tick or untick entries as having appeared on the statement. */
  cleared: z.object({ ids: z.array(z.string().uuid()).max(5000), on: z.boolean() })
}).partial()

/** The three figures that must agree, and what explains the gap between bank and books. */
export interface ReconciliationFigures {
  /** Ending balance on the bank statement. */
  statementCents: number
  /** Deposits recorded but not yet on the statement. */
  outstandingInCents: number
  /** Payments out recorded but not yet on the statement. */
  outstandingOutCents: number
  /** Statement balance adjusted for what is outstanding. */
  adjustedBankCents: number
  /** The trust ledger's balance on the statement date. */
  bookCents: number
  /** The sum of every matter's balance on the statement date. */
  ledgerCents: number
  /** The IOLTA account in the general books on the statement date. */
  booksCents: number
  /** adjustedBankCents minus bookCents; zero when reconciled. */
  differenceCents: number
  agrees: boolean
}

export function reconciliationFigures(input: { statementCents: number, outstanding: number[], bookCents: number, ledgerCents: number, booksCents: number }): ReconciliationFigures {
  const outstandingInCents = input.outstanding.filter(a => a > 0).reduce((n, a) => n + a, 0)
  const outstandingOutCents = -input.outstanding.filter(a => a < 0).reduce((n, a) => n + a, 0)
  const adjustedBankCents = input.statementCents + outstandingInCents - outstandingOutCents
  const differenceCents = adjustedBankCents - input.bookCents
  return {
    statementCents: input.statementCents, outstandingInCents, outstandingOutCents, adjustedBankCents,
    bookCents: input.bookCents, ledgerCents: input.ledgerCents, booksCents: input.booksCents, differenceCents,
    agrees: differenceCents === 0 && input.bookCents === input.ledgerCents && input.bookCents === input.booksCents
  }
}

export interface ReconciliationEntry {
  id: string
  date: string
  kind: string
  amountCents: number
  party: string
  reference: string | null
  memo: string
  matterTitle: string
  clientName: string
  cleared: boolean
}

/** What the reconciliation screen receives. */
export interface ReconciliationView extends ReconciliationFigures {
  reconciliation: { id: string, statementDate: string, statementBalanceCents: number, status: string, notes: string | null, completedAt: string | null }
  entries: ReconciliationEntry[]
  outstanding: ReconciliationEntry[]
  matters: { matterId: string, matterTitle: string, clientName: string, balanceCents: number }[]
}
