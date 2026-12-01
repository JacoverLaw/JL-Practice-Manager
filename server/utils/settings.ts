import { eq } from 'drizzle-orm'
import { appSettings, integrations } from '../db/schema'
import { EmailSettings, InvoiceSettings } from '#shared/invoiceSettings'
import { decryptSecret, encryptSecret } from './crypto'
import type { PdfLogo } from './invoicePdf'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

export async function getSetting<T = unknown>(db: Db | Tx, key: string): Promise<T | null> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, key)).limit(1)
  return row ? row.value as T : null
}

export async function putSetting(db: Db | Tx, key: string, value: unknown) {
  await db.insert(appSettings).values({ key, value })
    .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } })
}

export async function deleteSetting(db: Db | Tx, key: string) {
  await db.delete(appSettings).where(eq(appSettings.key, key))
}

/** The invoice settings, with defaults for anything never set. */
export async function loadInvoiceSettings(db: Db | Tx): Promise<InvoiceSettings> {
  const stored = await getSetting(db, 'invoice')
  const parsed = InvoiceSettings.safeParse(stored ?? {})
  // A stored value that no longer fits (after an upgrade) falls back to defaults rather than blocking invoices.
  return parsed.success ? parsed.data : InvoiceSettings.parse({})
}

export async function loadLogo(db: Db | Tx): Promise<PdfLogo | null> {
  const stored = await getSetting<{ mime: string, data: string }>(db, 'invoice_logo')
  return stored ? { mime: stored.mime, data: Buffer.from(stored.data, 'base64') } : null
}

export async function loadEmailSettings(db: Db | Tx): Promise<EmailSettings> {
  const parsed = EmailSettings.safeParse(await getSetting(db, 'email') ?? {})
  return parsed.success ? parsed.data : EmailSettings.parse({})
}

/** The mail password, kept encrypted beside the other connection secrets. */
export async function loadSmtpPassword(db: Db | Tx): Promise<string | null> {
  const [row] = await db.select().from(integrations).where(eq(integrations.key, 'smtp')).limit(1)
  return row?.secretsEnc ? (JSON.parse(decryptSecret(row.secretsEnc)) as { password: string }).password : null
}

export async function saveSmtpPassword(db: Db | Tx, password: string | null) {
  const values = { secretsEnc: password ? encryptSecret(JSON.stringify({ password })) : null, updatedAt: new Date() }
  await db.insert(integrations).values({ key: 'smtp', ...values })
    .onConflictDoUpdate({ target: integrations.key, set: values })
}
