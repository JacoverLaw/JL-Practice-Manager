import { z } from 'zod'

/** How a vendor payment can be sent. */
export const PAY_METHODS = ['ach', 'same_day_ach', 'wire', 'intl_wire', 'wise', 'check', 'card', 'zelle', 'other'] as const
export type PayMethod = typeof PAY_METHODS[number]
export const PAY_METHOD_LABELS: Record<PayMethod, string> = {
  ach: 'ACH',
  same_day_ach: 'Same-day ACH',
  wire: 'Wire (US)',
  intl_wire: 'International wire',
  wise: 'Wise transfer',
  check: 'Check',
  card: 'Card',
  zelle: 'Zelle',
  other: 'Other'
}
/** What BILL can send for us. */
export const BILL_METHODS = ['ach', 'check', 'intl_wire'] as const satisfies readonly PayMethod[]

/** A charge for sending one payment: a flat amount plus a percentage, never more than the cap. */
export const FeeRule = z.object({
  fixedCents: z.number().int().min(0).max(100_000).default(0),
  percent: z.number().min(0).max(10).default(0),
  maxCents: z.number().int().min(0).max(1_000_000).nullable().default(null)
})
export type FeeRule = z.infer<typeof FeeRule>

const rules = (defaults: Partial<Record<PayMethod, Partial<FeeRule>>>) =>
  z.object(Object.fromEntries(PAY_METHODS.map(m => [m, FeeRule.default(FeeRule.parse(defaults[m] ?? {}))])) as Record<PayMethod, z.ZodDefault<typeof FeeRule>>)

/**
 * What the bank and BILL charge per payment, and whether a fee on a client's
 * cost is passed on to the client. Firm-wide, kept in app_settings 'payment_fees'.
 * The defaults are the published prices as of December 2026; change them when the bank does.
 */
export const PaymentFees = z.object({
  /** A fee on a payment for a client's matter goes on that matter as its own billable cost line. */
  passThrough: z.boolean().default(true),
  /** Paid from the bank's own website (Chase). */
  bank: rules({ ach: { fixedCents: 250 }, same_day_ach: { percent: 1, maxCents: 2500 }, wire: { fixedCents: 2500 }, intl_wire: { fixedCents: 4000 } }).prefault({}),
  /** Paid through BILL. */
  bill: rules({ ach: { fixedCents: 59 }, same_day_ach: { fixedCents: 1199 }, check: { fixedCents: 199 }, intl_wire: { fixedCents: 1999 } }).prefault({})
})
export type PaymentFees = z.infer<typeof PaymentFees>

export function feeFor(rule: FeeRule | undefined, amountCents: number) {
  if (!rule) return 0
  const fee = rule.fixedCents + Math.round(amountCents * rule.percent / 100)
  return rule.maxCents == null ? fee : Math.min(fee, rule.maxCents)
}

/**
 * Who bears a payment's fee. Each bill line carries its share of the fee by
 * amount; a line on a client's matter passes its share to that matter when
 * the firm passes fees on, and the rest is the firm's own bank fee. Shares
 * always add up to the fee, any odd cent going to the largest line.
 */
export function allocateFee(lines: { amountCents: number, matterId: string | null }[], feeCents: number, passThrough: boolean) {
  const out: { matterId: string | null, cents: number }[] = []
  if (feeCents <= 0) return out
  const total = lines.reduce((n, l) => n + l.amountCents, 0)
  if (!passThrough || total <= 0 || !lines.some(l => l.matterId)) return [{ matterId: null, cents: feeCents }]
  const shares = lines.map(l => Math.floor(feeCents * l.amountCents / total))
  const largest = lines.reduce((best, l, i) => l.amountCents > lines[best]!.amountCents ? i : best, 0)
  shares[largest]! += feeCents - shares.reduce((n, s) => n + s, 0)
  const byMatter = new Map<string | null, number>()
  lines.forEach((l, i) => byMatter.set(l.matterId, (byMatter.get(l.matterId) ?? 0) + shares[i]!))
  for (const [matterId, cents] of byMatter) if (cents > 0) out.push({ matterId, cents })
  return out
}

/** The billable line a client sees for a passed-on fee. */
export function feeDescription(method: string | null, vendor: string, number: string | null) {
  const kind = method === 'wise' ? 'Wise transfer fee' : method === 'intl_wire' ? 'International wire fee' : method === 'wire' ? 'Wire transfer fee' : method === 'check' ? 'Check fee' : 'Payment fee'
  return `${kind}, ${vendor}${number ? ` invoice ${number}` : ''}`
}

// ── BILL ───────────────────────────────────────────────────────────────────

export const BillSettings = z.object({
  environment: z.enum(['sandbox', 'production']).default('sandbox'),
  /** The BILL user the app signs in as, and their organization. */
  username: z.string().trim().max(200).default(''),
  organizationId: z.string().trim().max(80).default(''),
  /** BILL's id for the bank account it pays from, which must be the operating account. */
  fundingAccountId: z.string().trim().max(80).nullable().default(null),
  /** Our operating account, where BILL's withdrawals show up. */
  bankAccountId: z.string().uuid().nullable().default(null)
})
export type BillSettings = z.infer<typeof BillSettings>

export const BillSave = BillSettings.extend({
  devKey: z.string().trim().max(200).optional(),
  password: z.string().max(200).optional()
})

export const BillPayInput = z.object({
  method: z.enum(BILL_METHODS),
  amountCents: z.number().int().min(1).max(100_000_000),
  processOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
})
export type BillPayInput = z.infer<typeof BillPayInput>

/** One BILL payment for several bills: BILL combines a vendor's bills into one payment when the vendor is set to. */
export const BillPayManyInput = z.object({
  method: z.enum(BILL_METHODS),
  processOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  bills: z.array(z.object({ billId: z.string().uuid(), amountCents: z.number().int().min(1).max(100_000_000) })).min(2, 'Choose at least two expenses').max(50)
})
export type BillPayManyInput = z.infer<typeof BillPayManyInput>

/**
 * BILL's payment status in our words. `out` means the money has left the bank,
 * which is when a cash-basis payment counts.
 */
export function billPaymentState(status: string | null | undefined): 'scheduled' | 'out' | 'failed' | 'canceled' {
  const s = String(status ?? '').toUpperCase()
  if (/CANCEL|VOID/.test(s)) return 'canceled'
  if (/FAIL|RETURN|REJECT|DECLIN|ERROR/.test(s)) return 'failed'
  if (['PROCESSED', 'SENT', 'DELIVERED', 'CLEARED', 'PAID', 'DISBURSED', 'COMPLETED'].includes(s)) return 'out'
  return 'scheduled'
}

export const BILL_STATUS_WORDS: Record<string, string> = {
  SCHEDULED: 'Scheduled',
  WAITING_ON_APPROVAL: 'Waiting for approval at BILL',
  READY_TO_FUND: 'Waiting for funds',
  PROCESSED: 'Taken from the bank',
  SENT: 'Sent to the vendor',
  DELIVERED: 'Delivered',
  CLEARED: 'Cleared'
}

// ── Wise ───────────────────────────────────────────────────────────────────

export const WiseSettings = z.object({
  environment: z.enum(['sandbox', 'production']).default('production'),
  /** The Wise business profile payments are made from. */
  profileId: z.string().trim().max(40).nullable().default(null),
  /** The Wise USD balance transfers are paid from. */
  balanceId: z.string().trim().max(40).nullable().default(null),
  /** Our bank account standing for that Wise balance in the books. */
  bankAccountId: z.string().uuid().nullable().default(null)
})
export type WiseSettings = z.infer<typeof WiseSettings>

export const WiseSave = WiseSettings.pick({ environment: true, profileId: true }).extend({
  token: z.string().trim().max(400).optional(),
  /** Wise activity from this day on comes in to the Bank tab. Left out, the day Wise is first connected. */
  feedStartsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date').optional()
})

/**
 * Paying a bill through Wise. In USD, `amountCents` is what the vendor gets.
 * In another currency, `targetAmount` is what the vendor's invoice says in
 * that currency, and the dollars are what Wise charges for it. `quoteId` is
 * the quote the person saw, so the rate and fee paid are the ones shown.
 */
export const WisePayInput = z.object({
  quoteId: z.string().trim().min(1).max(80),
  /** When the dollars differ from the bill, change the bill to match first (only an unpaid bill). */
  matchBill: z.boolean().default(false)
})
export type WisePayInput = z.infer<typeof WisePayInput>

/** One Wise transfer for several bills of one vendor. */
export const WisePayManyInput = WisePayInput.extend({ billIds: z.array(z.string().uuid()).min(2, 'Choose at least two expenses').max(50) })
export type WisePayManyInput = z.infer<typeof WisePayManyInput>
export const WiseQuoteManyInput = z.object({
  billIds: z.array(z.string().uuid()).min(2).max(50),
  amountCents: z.number().int().min(1).max(100_000_000).optional(),
  targetAmount: z.number().positive().max(1_000_000_000).optional()
}).refine(v => !!v.amountCents !== !!v.targetAmount, 'Enter the amount to pay.')

/** A transfer reference that names the vendor's invoices, within the 18 characters banks pass on. */
export function wiseReference(numbers: (string | null)[]) {
  const clean = numbers.map(n => (n ?? '').replace(/[^A-Za-z0-9\-]/g, '')).filter(Boolean)
  if (numbers.length === 1 && clean.length === 1) return `Inv ${clean[0]}`.slice(0, 18)
  const listed = `Inv ${clean.join(' ')}`
  if (clean.length === numbers.length && listed.length <= 18) return listed
  return numbers.length === 1 ? 'Payment' : `${numbers.length} invoices`
}

export const WiseQuoteInput = z.object({
  /** Dollars the vendor gets, when they are paid in USD. */
  amountCents: z.number().int().min(1).max(100_000_000).optional(),
  /** What the vendor gets in their own currency, as on their invoice. */
  targetAmount: z.number().positive().max(1_000_000_000).optional()
}).refine(v => !!v.amountCents !== !!v.targetAmount, 'Enter the amount to pay.')
export type WiseQuoteInput = z.infer<typeof WiseQuoteInput>

/**
 * Wise's transfer status in our words. `out` means the money has left the
 * Wise balance, which is when a cash-basis payment counts; `waiting` means
 * the transfer exists but was never funded.
 */
export function wiseTransferState(status: string | null | undefined): 'waiting' | 'out' | 'failed' | 'canceled' {
  const s = String(status ?? '').toLowerCase()
  if (s === 'cancelled' || s === 'canceled') return 'canceled'
  if (['bounced_back', 'funds_refunded', 'charged_back'].includes(s)) return 'failed'
  if (s === 'incoming_payment_waiting' || s === '') return 'waiting'
  return 'out'
}

export const WISE_STATUS_WORDS: Record<string, string> = {
  incoming_payment_waiting: 'Waiting for funds',
  incoming_payment_initiated: 'Being funded',
  processing: 'Processing at Wise',
  funds_converted: 'Converted',
  outgoing_payment_sent: 'Sent to the vendor',
  bounced_back: 'Bounced back',
  funds_refunded: 'Refunded',
  charged_back: 'Charged back',
  cancelled: 'Cancelled'
}

/** Splits a new total across a bill's lines in proportion, cent for cent, the odd cents to the largest line. */
export function rescaleLines(amounts: number[], newTotal: number) {
  const total = amounts.reduce((n, a) => n + a, 0)
  if (total <= 0 || !amounts.length) return amounts
  const out = amounts.map(a => Math.floor(newTotal * a / total))
  const largest = amounts.reduce((best, a, i) => a > amounts[best]! ? i : best, 0)
  out[largest]! += newTotal - out.reduce((n, a) => n + a, 0)
  return out
}
