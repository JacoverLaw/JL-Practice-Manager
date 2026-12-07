import { eq } from 'drizzle-orm'
import { intakes } from '../db/schema'
import { GOOD_STATUSES } from '#shared/onlinePayments'
import { LetterSettings, fieldsIn, pickSigned, type LetterTemplate } from '#shared/intakeLetters'
import type { GoogleApi } from './google'
import type { ConfidoApi } from './confido'
import { confidoClientFor } from './confido'
import type { IntakeReader } from './intakeSources'
import { getSetting, putSetting } from './settings'
import { ledgerFail as fail } from './ledger'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * Engagement letters in Drive and the retainer link. The app makes folders
 * and documents only inside "Prospects" and the templates folder it made
 * itself; it never deletes, moves or shares anything.
 */

const FOLDER = 'application/vnd.google-apps.folder'
const DOC = 'application/vnd.google-apps.document'

export async function loadLetterSettings(db: Db | Tx): Promise<LetterSettings> {
  const parsed = LetterSettings.safeParse(await getSetting(db, 'intake_letters') ?? {})
  return parsed.success ? parsed.data : LetterSettings.parse({})
}
export async function saveLetterSettings(db: Db | Tx, s: LetterSettings) {
  await putSetting(db, 'intake_letters', s)
}

/** Whether a Drive file or folder is still there and not in the trash. */
async function alive(api: GoogleApi, id: string | null): Promise<boolean> {
  if (!id) return false
  try {
    const f = await api<{ trashed?: boolean }>(`/drive/v3/files/${encodeURIComponent(id)}`, { fields: 'id,trashed', supportsAllDrives: true })
    return !f.trashed
  }
  catch (e: any) {
    if (e?.statusCode === 404) return false
    throw e
  }
}

async function makeFolder(api: GoogleApi, name: string, parent: string) {
  const f = await api<{ id: string }>('/drive/v3/files', { fields: 'id', supportsAllDrives: true }, {
    method: 'POST', body: { name, mimeType: FOLDER, parents: [parent] }
  })
  return f.id
}

/** "Prospects" in My Drive, made the first time (or again if it was trashed). */
export async function prospectsFolder(db: Db, api: GoogleApi): Promise<string> {
  const s = await loadLetterSettings(db)
  if (await alive(api, s.prospectsFolderId)) return s.prospectsFolderId!
  const id = await makeFolder(api, 'Prospects', 'root')
  await saveLetterSettings(db, { ...s, prospectsFolderId: id })
  return id
}

/** The prospect's own folder inside Prospects, named after them. */
export async function intakeFolder(db: Db, api: GoogleApi, intake: { id: string, driveFolderId: string | null }, name: string): Promise<string> {
  if (await alive(api, intake.driveFolderId)) return intake.driveFolderId!
  const parent = await prospectsFolder(db, api)
  const id = await makeFolder(api, name.replace(/[\\/]/g, ' ').trim() || 'Prospect', parent)
  await db.update(intakes).set({ driveFolderId: id }).where(eq(intakes.id, intake.id))
  return id
}

/** A Google Doc's text. */
export const docText = (api: GoogleApi, id: string) =>
  api<string>(`/drive/v3/files/${encodeURIComponent(id)}/export`, { mimeType: 'text/plain' }, { text: true })

/** Replaces each {{Field}} (or any exact text) in a Google Doc. */
async function replaceAll(api: GoogleApi, docId: string, pairs: { find: string, replace: string }[]) {
  const requests = pairs.filter(p => p.find).map(p => ({ replaceAllText: { containsText: { text: p.find, matchCase: true }, replaceText: p.replace } }))
  if (!requests.length) return
  await api(`/docs/v1/documents/${encodeURIComponent(docId)}:batchUpdate`, {}, { method: 'POST', body: { requests } })
}

/** Checks a Google Doc can be used as a template: it must be a Google Doc, and it reports the {{fields}} it uses. */
export async function readTemplate(api: GoogleApi, id: string): Promise<LetterTemplate & { fields: string[] }> {
  const f = await api<{ id: string, name: string, mimeType: string, trashed?: boolean }>(`/drive/v3/files/${encodeURIComponent(id)}`, { fields: 'id,name,mimeType,trashed', supportsAllDrives: true })
  if (f.trashed) throw fail(409, 'That document is in the trash.')
  if (f.mimeType !== DOC) throw fail(400, 'A template has to be a Google Doc. For a Word file or PDF, use "Make one from a past letter".')
  return { id: f.id, name: f.name, fields: fieldsIn(await docText(api, f.id)) }
}

/**
 * Turns a past letter (Word, PDF or Google Doc) into a template: a Google Doc
 * copy in the templates folder, with the client's details swapped for fields
 * by Claude. The original is left as it is.
 */
export async function templateFromLetter(db: Db, api: GoogleApi, reader: IntakeReader, fileId: string, name?: string) {
  const src = await api<{ id: string, name: string, mimeType: string }>(`/drive/v3/files/${encodeURIComponent(fileId)}`, { fields: 'id,name,mimeType', supportsAllDrives: true })
  const s = await loadLetterSettings(db)
  let folder = s.templatesFolderId
  if (!(await alive(api, folder))) {
    folder = await makeFolder(api, 'Engagement letter templates', 'root')
    await saveLetterSettings(db, { ...s, templatesFolderId: folder })
  }
  const title = name?.trim() || `Engagement letter template (from ${src.name.replace(/\.(docx?|pdf)$/i, '')})`
  const copy = await api<{ id: string, name: string }>(`/drive/v3/files/${encodeURIComponent(src.id)}/copy`, { fields: 'id,name', supportsAllDrives: true }, {
    method: 'POST', body: { name: title, mimeType: DOC, parents: [folder] }
  })
  const text = await docText(api, copy.id)
  const marks = await reader.templatize(text.slice(0, 60000))
  // Only text that is really in the letter, longest first so a full name goes before a part of it.
  const pairs = marks.replacements
    .filter(r => r.find.trim().length > 1 && !r.find.includes('\n') && text.includes(r.find))
    .filter((r, i, all) => all.findIndex(x => x.find === r.find) === i)
    .sort((a, b) => b.find.length - a.find.length)
    .map(r => ({ find: r.find, replace: r.field ? `{{${r.field}}}` : '' }))
  await replaceAll(api, copy.id, pairs)
  return { id: copy.id, name: copy.name, fields: fieldsIn(await docText(api, copy.id)), replaced: pairs.length }
}

/** Copies the template into the prospect's folder and fills in its fields. */
export async function makeLetter(api: GoogleApi, templateId: string, folderId: string, name: string, values: Record<string, string>) {
  const copy = await api<{ id: string, name: string }>(`/drive/v3/files/${encodeURIComponent(templateId)}/copy`, { fields: 'id,name', supportsAllDrives: true }, {
    method: 'POST', body: { name, parents: [folderId] }
  })
  await replaceAll(api, copy.id, Object.entries(values).map(([k, v]) => ({ find: `{{${k}}}`, replace: v })))
  return copy
}

/** The signed copy Google eSignature saved in the prospect's folder, if it is there yet. */
export async function findSignedCopy(api: GoogleApi, folderId: string, letter: { name: string | null, madeAt: Date | string | null }) {
  const page = await api<{ files?: { id: string, name: string, createdTime: string, mimeType: string }[] }>('/drive/v3/files', {
    q: `'${folderId.replace(/'/g, '')}' in parents and trashed = false`,
    fields: 'files(id,name,createdTime,mimeType)',
    orderBy: 'createdTime desc',
    pageSize: 50,
    supportsAllDrives: true,
    includeItemsFromAllDrives: true
  })
  return pickSigned(page.files ?? [], letter)
}

export const docUrl = (id: string) => `https://docs.google.com/document/d/${id}/edit`
export const fileUrl = (id: string) => `https://drive.google.com/file/d/${id}/view`
export const folderUrl = (id: string) => `https://drive.google.com/drive/folders/${id}`

// ── The retainer ──────────────────────────────────────────────────────────

/**
 * A Confido page where the prospect pays the retainer into trust. Card fees
 * are never added on (the money is the client's). Asking again with another
 * amount changes the same link.
 */
export async function retainerLink(db: Db, api: ConfidoApi, settings: { trustBankAccountId: string | null, allowAch: boolean, allowCard: boolean }, intake: { id: string, contactId: string, retainerLinkId: string | null, retainerPaidCents: number }, amountCents: number) {
  if (!settings.trustBankAccountId) throw fail(409, 'Choose the Confido trust account for retainers under Settings, Integrations, Confido.')
  if (intake.retainerPaidCents > 0) throw fail(409, 'The retainer has already been paid.')
  const fields = 'id url status'
  if (intake.retainerLinkId) {
    const r = await api<{ paymentLinkUpdate: { paymentLink: { id: string, url: string } } }>(
      `mutation($input: PaymentLinkUpdateInput!) { paymentLinkUpdate(input: $input) { paymentLink { ${fields} } } }`,
      { input: { id: intake.retainerLinkId, amounts: [{ amount: amountCents, bankAccountId: settings.trustBankAccountId }] } })
    return r.paymentLinkUpdate.paymentLink
  }
  const methods = [...(settings.allowAch ? ['ACH'] : []), ...(settings.allowCard ? ['CREDIT', 'DEBIT'] : [])]
  if (!methods.length) throw fail(409, 'Allow card or bank transfer (or both) under Settings, Integrations, Confido.')
  const clientId = await confidoClientFor(db, api, intake.contactId)
  const made = await api<{ paymentLinkCreate: { paymentLink: { id: string, url: string } } }>(
    `mutation($input: PaymentLinkCreateInput!) { paymentLinkCreate(input: $input) { paymentLink { ${fields} } } }`,
    { input: {
      clientId,
      amounts: [{ amount: amountCents, bankAccountId: settings.trustBankAccountId }],
      memo: 'Retainer',
      metadata: { intakeId: intake.id },
      partialPaymentAllowed: false,
      paymentMethodsAllowed: methods,
      sendReceipts: true,
      surchargeEnabled: false
    } })
  return made.paymentLinkCreate.paymentLink
}

/** What has been paid on the retainer link so far, and the date of the first payment. */
export async function retainerPaid(api: ConfidoApi, linkId: string): Promise<{ cents: number, on: string | null }> {
  const r = await api<{ transactionsList: { transactions: { amountProcessed: number, surchargeAmount: number, status_v2: string, createdOn: string }[] } }>(`
    query($links: [String!]) {
      transactionsList(paymentLinkIds: $links, types: [achPayment, ccPayment], limit: 50, orderBy: ["createdOn"], orderDir: [ASC]) {
        transactions { amountProcessed surchargeAmount status_v2 createdOn }
      }
    }`, { links: [linkId] })
  const good = r.transactionsList.transactions.filter(t => (GOOD_STATUSES as readonly string[]).includes(t.status_v2))
  const cents = good.reduce((n, t) => n + t.amountProcessed - Math.max(0, t.surchargeAmount ?? 0), 0)
  const on = good[0] ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(good[0].createdOn)) : null
  return { cents, on }
}
