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
