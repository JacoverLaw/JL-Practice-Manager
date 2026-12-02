import { and, asc, desc, eq, ilike, isNotNull } from 'drizzle-orm'
import { appSettings, contacts, emailLog, emailTemplates, matterContacts } from '../db/schema'
import { DEFAULT_TEMPLATES, STATEMENT_TEMPLATE, fillTemplate, parseAddresses, type EmailKind, type InvoiceSettings, type MergeValues, type TemplateKind } from '#shared/invoiceSettings'
import { formatCents, matterRef } from '#shared/practice'
import { payLinkLine } from '#shared/onlinePayments'
import { loadInvoice } from './billing'
import type { PdfInvoice } from './invoicePdf'
import type { SendFn } from './mailer'
import { mailError } from './mailer'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
type Loaded = Awaited<ReturnType<typeof loadInvoice>>

const fail = (statusCode: number, statusMessage: string) => Object.assign(new Error(statusMessage), { statusCode, statusMessage })

const longDay = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' })
const day = (d: string | null) => d ? longDay.format(new Date(`${d}T00:00:00Z`)) : ''

/** The address where the client can pay this invoice online, while one is open. */
export const payUrl = (d: Pick<Loaded, 'paymentLink'>) => d.paymentLink?.status === 'open' ? d.paymentLink.url : null

export function toPdfInvoice(d: Loaded): PdfInvoice {
  return {
    payUrl: payUrl(d),
    ...d.invoice,
    matterNumber: matterRef({ number: d.matterNumber, title: d.matterTitle, clientName: d.clientName }) ?? '',
    matterTitle: d.matterTitle,
    clientName: d.clientName,
    clientAddress: d.clientAddress,
    lines: d.lines,
    payments: d.payments
  }
}

/** Puts the standard templates in place the first time templates are looked at. */
export async function ensureTemplates(db: Db) {
  await db.transaction(async (tx) => {
    const inserted = await tx.insert(appSettings).values({ key: 'email_templates_seeded', value: true }).onConflictDoNothing().returning()
    if (inserted.length) await tx.insert(emailTemplates).values(DEFAULT_TEMPLATES)
    const combined = await tx.insert(appSettings).values({ key: 'email_templates_seeded_statement', value: true }).onConflictDoNothing().returning()
    if (combined.length) await tx.insert(emailTemplates).values(STATEMENT_TEMPLATE)
  })
}

export async function listTemplates(db: Db, kind?: TemplateKind) {
  await ensureTemplates(db)
  return await db.select().from(emailTemplates)
    .where(kind ? eq(emailTemplates.kind, kind) : undefined)
    .orderBy(asc(emailTemplates.kind), desc(emailTemplates.isDefault), asc(emailTemplates.name))
}

/** Only one template of a kind is the default. */
export async function clearDefault(tx: Tx, kind: string) {
  await tx.update(emailTemplates).set({ isDefault: false }).where(and(eq(emailTemplates.kind, kind), eq(emailTemplates.isDefault, true)))
}

const shortDay = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' })
/** One line of {{invoice_list}}. */
export function invoiceListLine(d: Loaded): string {
  const inv = d.invoice
  const due = inv.dueOn ? `, due ${shortDay.format(new Date(`${inv.dueOn}T00:00:00Z`))}` : ''
  const pay = payUrl(d)
  return `Invoice ${inv.number ?? ''} (${d.matterTitle})${due}: ${formatCents(Math.max(0, inv.totalCents - inv.paidCents))}${pay ? `, pay online at ${pay}` : ''}`
}

/** What each {{placeholder}} becomes for this invoice. */
export function mergeValues(d: Loaded, settings: InvoiceSettings, today: string): MergeValues {
  const inv = d.invoice
  const last = d.payments.at(-1)
  const overdue = inv.dueOn && inv.dueOn < today
    ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${inv.dueOn}T00:00:00Z`)) / 86_400_000)
    : 0
  return {
    client_name: d.clientName,
    first_name: (d.clientType === 'person' && d.clientFirstName) || d.clientName,
    invoice_number: inv.number ?? '',
    invoice_date: day(inv.issuedOn),
    due_date: day(inv.dueOn),
    total: formatCents(inv.totalCents),
    amount_paid: formatCents(inv.paidCents),
    balance_due: formatCents(Math.max(0, inv.totalCents - inv.paidCents)),
    days_overdue: String(overdue),
    invoice_list: invoiceListLine(d),
    invoice_count: '1',
    total_due: formatCents(Math.max(0, inv.totalCents - inv.paidCents)),
    matter_title: d.matterTitle,
    matter_number: matterRef({ number: d.matterNumber, title: d.matterTitle, clientName: d.clientName }) ?? '',
    last_payment_amount: last ? formatCents(last.amountCents) : '',
    last_payment_date: last ? day(last.receivedOn) : '',
    payment_instructions: settings.text.paymentInstructions,
    pay_link: payUrl(d) ?? '',
    firm_name: settings.firm.name,
    firm_phone: settings.firm.phone
  }
}

/**
 * Fills a message body. When the invoice can be paid online and the template
 * does not place {{pay_link}} itself, the link goes in with the payment
 * instructions (or at the end when there are none). Receipts never get one.
 */
export function fillBody(body: string, values: MergeValues, kind: EmailKind) {
  if (kind === 'receipt') return fillTemplate(body, { ...values, pay_link: '' })
  if (!values.pay_link || /\{\{\s*pay_link\s*\}\}/i.test(body)) return fillTemplate(body, values)
  if (/\{\{\s*payment_instructions\s*\}\}/i.test(body)) {
    return fillTemplate(body, { ...values, payment_instructions: [payLinkLine(values.pay_link), values.payment_instructions].filter(Boolean).join('\n\n') })
  }
  return `${fillTemplate(body, values)}\n\n${payLinkLine(values.pay_link)}`
}

/**
 * Who an invoice email goes to: the client's own address, or failing that the
 * people on the matter whose role mentions billing.
 */
export async function recipientsFor(db: Db, d: Loaded): Promise<string[]> {
  const own = d.clientEmail ? parseAddresses(d.clientEmail) : null
  if (own?.length) return own
  const billing = await db.select({ email: contacts.email }).from(matterContacts)
    .innerJoin(contacts, eq(contacts.id, matterContacts.contactId))
    .where(and(eq(matterContacts.matterId, d.invoice.matterId), ilike(matterContacts.role, '%bill%'), isNotNull(contacts.email)))
  return [...new Set(billing.flatMap(b => parseAddresses(b.email ?? '') ?? []))]
}

/** Why an invoice cannot get this kind of email, or null when it can. */
export function emailBlocker(d: Loaded, kind: EmailKind): string | null {
  const inv = d.invoice
  if (inv.status === 'draft') return 'Issue the invoice first.'
  if (inv.status === 'void') return 'This invoice is void.'
  if (kind === 'reminder' && inv.status === 'paid') return 'This invoice is already paid.'
  if (kind === 'receipt' && inv.paidCents <= 0) return 'No payment has been recorded on this invoice.'
  return null
}

/** The message as it would go out, for looking over before sending. */
export async function draftEmail(db: Db, invoiceId: string, kind: EmailKind, templateId: string | null | undefined, settings: InvoiceSettings, today: string) {
  const d = await loadInvoice(db, invoiceId)
  const templates = await listTemplates(db, kind)
  const template = templates.find(t => t.id === templateId) ?? templates[0] ?? null
  const values = mergeValues(d, settings, today)
  return {
    data: d,
    template,
    to: await recipientsFor(db, d),
    subject: template ? fillTemplate(template.subject, values).replace(/\s*\n\s*/g, ' ') : '',
    body: template ? fillBody(template.body, values, kind) : '',
    blocker: emailBlocker(d, kind)
  }
}

export interface SendOne {
  invoiceId: string
  /** Other invoices the same message covers; each gets its own line in the record. */
  moreInvoiceIds?: string[]
  moreAttachments?: { filename: string, content: Buffer }[]
  kind: EmailKind
  templateName: string | null
  to: string[]
  cc: string[]
  subject: string
  body: string
  attachment: { filename: string, content: Buffer } | null
  userId: string | null
}

/** Sends one message and records it, whether it went or not. */
export async function sendAndLog(db: Db, send: SendFn, m: SendOne) {
  let error: string | null = null
  const files = [...(m.attachment ? [m.attachment] : []), ...(m.moreAttachments ?? [])]
  try {
    await send({
      to: m.to,
      cc: m.cc,
      subject: m.subject,
      text: m.body,
      attachments: files.length ? files.map(f => ({ ...f, contentType: 'application/pdf' })) : undefined
    })
  }
  catch (e) {
    error = mailError(e)
  }
  const [row] = await db.insert(emailLog).values([m.invoiceId, ...(m.moreInvoiceIds ?? [])].map(invoiceId => ({
    invoiceId,
    kind: m.kind,
    templateName: m.templateName,
    toAddresses: m.to.join(', '),
    ccAddresses: m.cc.length ? m.cc.join(', ') : null,
    subject: m.subject,
    body: m.body,
    attachment: files.map(f => f.filename).join(', ') || null,
    status: error ? 'failed' : 'sent',
    error,
    sentBy: m.userId
  }))).returning()
  return row!
}

export { fail as emailFail }
