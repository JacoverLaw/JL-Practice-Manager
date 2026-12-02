import { z } from 'zod'

/** Bringing bank transactions in through Plaid. Nothing secret: the client ID, secret and access tokens are kept encrypted elsewhere. */
export const PlaidSettings = z.object({
  /** 'sandbox' for Plaid's test banks; 'production' for the real bank. Plaid gives a different secret for each. */
  environment: z.enum(['sandbox', 'production']).default('sandbox')
})
export type PlaidSettings = z.infer<typeof PlaidSettings>

export const PlaidSave = PlaidSettings.extend({
  /** Left out (or empty) to keep what is saved. */
  clientId: z.string().trim().max(100).optional(),
  secret: z.string().trim().max(200).optional()
})

/** Ties an account at the bank to one of ours, and says from which day its lines come in. */
export const PlaidAccountLink = z.object({
  bankAccountId: z.uuid().nullable(),
  startsOn: z.iso.date().nullable()
})

/** What Link hands back after the person signs in at the bank. */
export const PlaidExchange = z.object({
  publicToken: z.string().trim().min(1).max(500),
  institutionName: z.string().trim().max(200).nullable().optional()
})

/** A transaction as Plaid's /transactions/sync returns it (only the fields used). */
export interface PlaidTxn {
  transaction_id: string
  account_id: string
  /** Plaid's sign: positive is money out of the account (or a charge on a card). */
  amount: number
  date: string
  name?: string | null
  merchant_name?: string | null
  original_description?: string | null
  pending: boolean
  check_number?: string | null
}

/** A Plaid transaction in our terms: negative is money out, and the bank's own wording where Plaid has it. */
export function fromPlaid(t: PlaidTxn) {
  return {
    id: t.transaction_id,
    plaidAccountId: t.account_id,
    date: t.date,
    description: (t.original_description || t.name || t.merchant_name || 'Bank transaction').replace(/\s+/g, ' ').trim(),
    amountCents: -Math.round(t.amount * 100),
    pending: t.pending,
    checkNumber: t.check_number || null
  }
}

/** Dollars from Plaid to cents, keeping "unknown" as null. */
export const toCents = (n: number | null | undefined) => n == null ? null : Math.round(n * 100)

export const sameDayKey = (date: string, amountCents: number) => `${date}|${amountCents}`

/**
 * Pairs incoming lines with lines already there for the same day and amount,
 * one for one, so a transaction brought in from a file and again from the feed
 * (or the other way round) is kept once. Returns, for each incoming line, the
 * id of the line it pairs with, or null when it is new.
 */
export function pairSameDay<T extends { date: string, amountCents: number }>(incoming: T[], existing: { id: string, date: string, amountCents: number }[]): (string | null)[] {
  const pool = new Map<string, string[]>()
  for (const e of existing) {
    const k = sameDayKey(e.date, e.amountCents)
    pool.set(k, [...(pool.get(k) ?? []), e.id])
  }
  return incoming.map(r => pool.get(sameDayKey(r.date, r.amountCents))?.shift() ?? null)
}

/** The day after a date, for starting a feed where the files left off. */
export function dayAfter(iso: string) {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

/** Plaid error codes that mean the person has to sign in at the bank again. */
export const RELOGIN_CODES = ['ITEM_LOGIN_REQUIRED', 'PENDING_EXPIRATION', 'ACCESS_NOT_GRANTED', 'NO_ACCOUNTS', 'INSUFFICIENT_CREDENTIALS', 'USER_PERMISSION_REVOKED']
