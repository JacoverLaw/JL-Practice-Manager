import { z } from 'zod'
import { EXPENSE_CATEGORIES } from './time'

/** What can be kept with an expense: what a receipt or vendor invoice usually comes as, and what the scanner can read. */
export const EXPENSE_FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const
export type ExpenseFileType = (typeof EXPENSE_FILE_TYPES)[number]
export const EXPENSE_FILE_MAX_BYTES = 20 * 1024 * 1024

export interface ExpenseFileMeta { id: string, fileName: string, contentType: string, sizeBytes: number }

/** What the scanner is asked to read off a receipt or vendor invoice. Anything not on the document is null. */
export const ScannedExpense = z.object({
  isExpenseDocument: z.boolean(),
  vendorName: z.string().nullable(),
  documentDate: z.string().nullable(),
  totalAmount: z.number().nullable(),
  currency: z.string().nullable(),
  description: z.string().nullable(),
  category: z.enum(EXPENSE_CATEGORIES).nullable(),
  invoiceNumber: z.string().nullable(),
  dueDate: z.string().nullable(),
  alreadyPaid: z.boolean().nullable(),
  matterReference: z.string().nullable()
})
export type ScannedExpense = z.infer<typeof ScannedExpense>

/** What the form fills in from a scan, after the server has checked it. */
export interface ExpenseScan {
  incurredOn: string | null
  amountCents: number | null
  /** Set when the amount is in another currency: the form then leaves the amount for a person to enter. */
  foreignCurrency: string | null
  /** The total in that currency, so the form can enter it as a bill in that currency. */
  foreignAmount: number | null
  description: string | null
  category: string | null
  vendorName: string | null
  /** The contact the vendor's name matched, if one did. */
  vendorId: string | null
  invoiceNumber: string | null
  dueOn: string | null
  /** True, false, or null when the document does not say. */
  alreadyPaid: boolean | null
  /** A docket or matter reference on the document, such as "Our ref ACME-0123". */
  matterReference: string | null
  notAnExpense: boolean
}

const isoDay = /^\d{4}-\d{2}-\d{2}$/

/** Turns what the scanner read into what the form can use, dropping anything malformed. */
export function toExpenseScan(s: ScannedExpense, vendorId: string | null): ExpenseScan {
  const day = (v: string | null) => (v && isoDay.test(v) && !Number.isNaN(Date.parse(v)) ? v : null)
  const usd = !s.currency || s.currency.toUpperCase() === 'USD'
  const amountCents = s.totalAmount != null && s.totalAmount > 0 && usd ? Math.round(s.totalAmount * 100) : null
  const clean = (v: string | null, max: number) => (v?.trim() ? v.trim().slice(0, max) : null)
  return {
    incurredOn: day(s.documentDate),
    amountCents,
    foreignCurrency: usd ? null : s.currency!.toUpperCase().slice(0, 8),
    foreignAmount: !usd && s.totalAmount != null && s.totalAmount > 0 ? s.totalAmount : null,
    description: clean(s.description, 500),
    category: s.category,
    vendorName: clean(s.vendorName, 200),
    vendorId,
    invoiceNumber: clean(s.invoiceNumber, 80),
    dueOn: day(s.dueDate),
    alreadyPaid: s.alreadyPaid,
    matterReference: clean(s.matterReference, 120),
    notAnExpense: !s.isExpenseDocument
  }
}

/** Finds the contact a vendor name on a document most likely is: an exact name first, then one name holding the other. */
export function matchVendor(name: string | null, contacts: { id: string, displayName: string, isVendor: boolean }[]): string | null {
  if (!name) return null
  const norm = (v: string) => v.toLowerCase().replace(/[.,]/g, '').replace(/\b(inc|llc|ltd|llp|pc|co|corp|corporation|company)\b/g, '').replace(/\s+/g, ' ').trim()
  const want = norm(name)
  if (want.length < 3) return null
  const ranked = [...contacts].sort((a, b) => Number(b.isVendor) - Number(a.isVendor))
  const exact = ranked.find(c => norm(c.displayName) === want)
  if (exact) return exact.id
  const partial = ranked.filter((c) => {
    const n = norm(c.displayName)
    return n.length >= 4 && (n.includes(want) || want.includes(n))
  })
  return partial.length === 1 ? partial[0]!.id : null
}
