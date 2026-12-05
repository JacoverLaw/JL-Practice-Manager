import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import { and, eq, inArray, isNull, lt } from 'drizzle-orm'
import { contacts, expenseFiles, integrations } from '../db/schema'
import { EXPENSE_FILE_MAX_BYTES, EXPENSE_FILE_TYPES, ScannedExpense, matchVendor, toExpenseScan, type ExpenseFileType, type ExpenseScan } from '#shared/expenseFiles'
import { EXPENSE_CATEGORIES } from '#shared/time'
import { decryptSecret, encryptSecret } from './crypto'
import { ledgerFail } from './ledger'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

// ── The scanner's key ──────────────────────────────────────────────────────

export async function loadScanner(db: Db | Tx) {
  const [row] = await db.select().from(integrations).where(eq(integrations.key, 'anthropic')).limit(1)
  const apiKey = row?.secretsEnc ? (JSON.parse(decryptSecret(row.secretsEnc)) as { apiKey: string }).apiKey : null
  return { apiKey, connectedAt: row?.connectedAt ?? null }
}

export async function saveScannerKey(db: Db | Tx, apiKey: string) {
  const values = { secretsEnc: encryptSecret(JSON.stringify({ apiKey })), connectedAt: new Date(), updatedAt: new Date() }
  await db.insert(integrations).values({ key: 'anthropic', ...values }).onConflictDoUpdate({ target: integrations.key, set: values })
}

export async function forgetScanner(db: Db | Tx) {
  await db.delete(integrations).where(eq(integrations.key, 'anthropic'))
}

// ── Files ──────────────────────────────────────────────────────────────────

const MAGIC: Record<ExpenseFileType, (b: Buffer) => boolean> = {
  'application/pdf': b => b.subarray(0, 5).toString('latin1') === '%PDF-',
  'image/jpeg': b => b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF,
  'image/png': b => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47])),
  'image/webp': b => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP'
}

/** Works out what a file is from its first bytes, whatever its name or the browser says. */
export function sniffType(data: Buffer): ExpenseFileType | null {
  return EXPENSE_FILE_TYPES.find(t => MAGIC[t](data)) ?? null
}

/**
 * Keeps an uploaded file. With no expense yet (a new expense, or one being
 * scanned before it is saved) it waits unattached; files left that way for a
 * day are cleared out on the next upload.
 */
export async function storeExpenseFile(db: Db | Tx, input: { fileName: string, data: Buffer, expenseId: string | null, billId?: string | null }, userId: string) {
  if (!input.data.length) throw ledgerFail(400, 'That file is empty.')
  if (input.data.length > EXPENSE_FILE_MAX_BYTES) throw ledgerFail(413, 'That file is too large. Use one under 20 MB.')
  const contentType = sniffType(input.data)
  if (!contentType) throw ledgerFail(400, 'Attach a PDF or a photo (JPEG, PNG or WebP).')
  await db.delete(expenseFiles).where(and(isNull(expenseFiles.expenseId), isNull(expenseFiles.billId), lt(expenseFiles.createdAt, new Date(Date.now() - 24 * 3600_000))))
  const fileName = (input.fileName.replace(/[\\/\r\n"]/g, '_').trim() || 'document').slice(0, 200)
  const [row] = await db.insert(expenseFiles).values({ expenseId: input.expenseId, billId: input.billId ?? null, fileName, contentType, sizeBytes: input.data.length, data: input.data, uploadedBy: userId })
    .returning({ id: expenseFiles.id, fileName: expenseFiles.fileName, contentType: expenseFiles.contentType, sizeBytes: expenseFiles.sizeBytes })
  return row!
}

/** Ties files uploaded before the expense was saved to it. Only unattached files can be claimed. */
export async function attachExpenseFiles(tx: Tx, expenseId: string, fileIds: string[]) {
  if (!fileIds.length) return
  const rows = await tx.update(expenseFiles).set({ expenseId }).where(and(inArray(expenseFiles.id, fileIds), isNull(expenseFiles.expenseId), isNull(expenseFiles.billId))).returning({ id: expenseFiles.id })
  if (rows.length !== new Set(fileIds).size) throw ledgerFail(409, 'One of the attached files is gone or already belongs to another expense. Attach it again.')
}

// ── Scanning ───────────────────────────────────────────────────────────────

/** Reads a document and returns what it says. Tests pass a stand-in. */
export type DocumentReader = (file: { contentType: ExpenseFileType, data: Buffer }) => Promise<ScannedExpense>

const { $schema: _, ...SCAN_SCHEMA } = z.toJSONSchema(ScannedExpense) as Record<string, unknown>

const SCAN_PROMPT = `This is a receipt or vendor invoice for a small intellectual property law firm (trademarks and copyrights). Read it and fill in the fields for the firm's expense record.

- isExpenseDocument: false if this is not a receipt, invoice or bill for something the firm bought or owes.
- vendorName: who was paid or who is billing the firm, as their business name appears (not the firm itself, Jacover Law).
- documentDate: the invoice or receipt date, as YYYY-MM-DD.
- totalAmount: the total charged or due, as a plain number (for "$1,250.00" give 1250). Use the grand total, not a subtotal.
- currency: the ISO code of totalAmount, such as USD or EUR.
- description: a short line a client could read on their invoice, such as "USPTO filing fee, Class 25" or "Courier to Munich associate". Under 120 characters.
- category: the closest of: ${EXPENSE_CATEGORIES.join(', ')}. Null if none fits.
- invoiceNumber: the vendor's invoice or receipt number.
- dueDate: the payment due date, as YYYY-MM-DD, if the document gives one.
- alreadyPaid: true if it shows the amount was paid (a receipt, "Paid", a zero balance, a card charge); false if it asks for payment; null if unclear.
- matterReference: any reference the firm or the vendor put on it to identify the case, such as "Your ref: ACME-0123", a docket number or a trademark serial number.

Use null for anything the document does not show. Do not guess.`

/** The real reader: Claude, through the Anthropic API, with the firm's key. */
export function claudeReader(apiKey: string): DocumentReader {
  const client = new Anthropic({ apiKey, maxRetries: 2, timeout: 120_000 })
  return async ({ contentType, data }) => {
    const source = { type: 'base64' as const, media_type: contentType as never, data: data.toString('base64') }
    let res
    try {
      res = await client.beta.messages.create({
        model: 'claude-opus-5-5',
        max_tokens: 4000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'low', format: { type: 'json_schema', schema: SCAN_SCHEMA } },
        messages: [{
          role: 'user',
          content: [
            contentType === 'application/pdf' ? { type: 'document', source } : { type: 'image', source },
            { type: 'text', text: SCAN_PROMPT }
          ] as never
        }]
      })
    }
    catch (e) {
      if (e instanceof Anthropic.AuthenticationError) throw ledgerFail(400, 'The scanning key was turned down by Anthropic. Check it under Settings, Integrations.')
      if (e instanceof Anthropic.RateLimitError) throw ledgerFail(429, 'The scanner is busy. Try again in a minute.')
      if (e instanceof Anthropic.BadRequestError) throw ledgerFail(400, `The scanner could not read this file: ${e.message}`)
      if (e instanceof Anthropic.APIError) throw ledgerFail(502, 'The scanner did not answer. Try again in a minute.')
      throw e
    }
    if (res.stop_reason === 'refusal') throw ledgerFail(422, 'The scanner would not read this document. Fill the expense in by hand.')
    const text = res.content.flatMap(b => (b.type === 'text' ? [b.text] : [])).join('')
    let parsed: unknown
    try { parsed = JSON.parse(text) }
    catch { throw ledgerFail(502, 'The scanner\'s answer was cut short. Try again.') }
    const ok = ScannedExpense.safeParse(parsed)
    if (!ok.success) throw ledgerFail(502, 'The scanner\'s answer was not in the expected shape. Try again.')
    return ok.data
  }
}

/** Reads a stored file and turns what it says into values for the expense form, matching the vendor to a contact. */
export async function scanExpenseFile(db: Db | Tx, fileId: string, read: DocumentReader): Promise<ExpenseScan> {
  const [file] = await db.select().from(expenseFiles).where(eq(expenseFiles.id, fileId)).limit(1)
  if (!file) throw ledgerFail(404, 'File not found')
  const scanned = await read({ contentType: file.contentType as ExpenseFileType, data: file.data })
  const people = scanned.vendorName
    ? await db.select({ id: contacts.id, displayName: contacts.displayName, isVendor: contacts.isVendor }).from(contacts)
    : []
  return toExpenseScan(scanned, matchVendor(scanned.vendorName, people))
}
