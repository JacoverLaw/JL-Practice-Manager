import { z } from 'zod'

/** How invoices are paid online through Confido. Nothing secret: the API key is kept encrypted elsewhere. */
export const ConfidoSettings = z.object({
  /** 'sandbox' for trying things out with test cards; 'production' for real money. */
  environment: z.enum(['sandbox', 'production']).default('sandbox'),
  /** The Confido bank account (operating) that invoice payments are paid into. */
  operatingBankAccountId: z.string().trim().max(100).nullable().default(null),
  /** The Confido trust (IOLTA) account that retainers from new clients are paid into. */
  trustBankAccountId: z.string().trim().max(100).nullable().default(null),
  allowCard: z.boolean().default(true),
  allowAch: z.boolean().default(true),
  /** Adds Confido's card fee to what the client pays, where state rules allow. */
  passCardFee: z.boolean().default(false),
  /** Makes a payment link by itself when an invoice or reminder email is drafted. */
  autoLink: z.boolean().default(true)
})
export type ConfidoSettings = z.infer<typeof ConfidoSettings>

export const ConfidoSave = ConfidoSettings.extend({
  /** Left out (or empty) to keep the key already saved. */
  apiKey: z.string().trim().max(500).optional()
})

/** Confido transaction states that mean the money is coming or has come. */
export const GOOD_STATUSES = ['PENDING', 'SUCCESSFUL', 'FUNDS_IN_TRANSIT', 'DEPOSITED', 'HELD'] as const
/** States that undo a payment after it was recorded. */
export const UNDONE_STATUSES = ['RETURNED', 'REFUNDED', 'PARTIALLY_REFUNDED', 'CHARGED_BACK', 'VOIDED'] as const

export const PROBLEM_WORDS: Record<string, string> = {
  RETURNED: 'returned by the bank',
  REFUNDED: 'refunded',
  PARTIALLY_REFUNDED: 'partly refunded',
  CHARGED_BACK: 'charged back by the card holder',
  VOIDED: 'voided'
}

/** The line added to an email when its template has no {{pay_link}}. */
export const payLinkLine = (url: string) => `${PAY_LINE_PREFIX}${url}`

/** Confido's pages where a client pays; in an email these become buttons. */
export const PAY_URL = /https:\/\/(?:pay|app)(?:\.sandbox)?\.confidolegal\.com\/[^\s<>"')]+/g
export const PAY_LINE_PREFIX = 'Pay online by card or bank transfer: '
