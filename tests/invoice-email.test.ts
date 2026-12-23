/** Invoice settings, the PDF, templates and the email log. Database parts need TEST_DATABASE_URL. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { contacts, emailLog, emailTemplates, expenses, matterContacts, matterStatuses, matters, payments, timeEntries, users } from '../server/db/schema'
import { createDraft, issueInvoice, loadInvoice, peekNextInvoiceNumber, recalcInvoice, setNextInvoiceNumber } from '../server/utils/billing'
import { SAMPLE_INVOICE, invoiceFileName, matterLine, renderInvoicePdf } from '../server/utils/invoicePdf'
import { draftEmail, emailBlocker, ensureTemplates, listTemplates, mergeValues, recipientsFor, sendAndLog, toPdfInvoice } from '../server/utils/invoiceEmail'
import { loadEmailSettings, loadInvoiceSettings, loadSmtpPassword, putSetting, saveSmtpPassword } from '../server/utils/settings'
import { mailError, textToHtml, type OutgoingMail } from '../server/utils/mailer'
import { DEFAULT_TEMPLATES, STATEMENT_TEMPLATE, EmailSettings, InvoiceSettings, fillTemplate, parseAddresses, unknownFields } from '../shared/invoiceSettings'
import { invoiceState } from '../shared/billing'
import { buildCombinedReminders, outstandingByClient } from '../server/utils/combinedReminders'
import { loadRecipientList, recipientCandidates, saveRecipientList, splitRecipients } from '../server/utils/invoiceRecipients'

const fonts = (f: 'sans' | 'serif') => ({ regular: fs.readFileSync(`server/assets/fonts/${f}-400.woff`), bold: fs.readFileSync(`server/assets/fonts/${f}-600.woff`) })
const pages = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length

describe('templates and addresses', () => {
  it('fills placeholders, leaves unknown ones, and closes gaps left by empty ones', () => {
    expect(fillTemplate('Invoice {{invoice_number}} for {{ Client_Name }}: {{nope}}', { invoice_number: '1042', client_name: 'Acme' }))
      .toBe('Invoice 1042 for Acme: {{nope}}')
    expect(fillTemplate('Hello\n\n{{payment_instructions}}\n\nThanks', { payment_instructions: '' })).toBe('Hello\n\nThanks')
  })
  it('spots placeholders it does not know', () => {
    expect(unknownFields('{{invoice_number}} {{invoice_no}} {{total}} {{Ballance}}')).toEqual(['invoice_no', 'Ballance'])
    for (const t of [...DEFAULT_TEMPLATES, STATEMENT_TEMPLATE]) expect(unknownFields(`${t.subject}\n${t.body}`)).toEqual([])
  })
  it('reads lists of addresses and rejects anything that is not one', () => {
    expect(parseAddresses('A@x.com, b@y.com; a@x.com')).toEqual(['a@x.com', 'b@y.com'])
    expect(parseAddresses('a@x.com, not-an-address')).toBeNull()
    expect(parseAddresses('  ')).toEqual([])
  })
  it('escapes the message when making the HTML copy', () => {
    expect(textToHtml('A & B <b>\nline two\n\nNext')).toContain('<p style="margin:0 0 14px">A &amp; B &lt;b&gt;<br>line two</p><p')
  })
  it('explains mail failures without repeating server chatter for sign-in errors', () => {
    expect(mailError({ code: 'EAUTH', response: '535 secret stuff' })).toBe('The mail server refused the username or password.')
    expect(mailError({ code: 'ECONNREFUSED' })).toMatch(/Could not reach/)
    expect(mailError({ code: 'EENVELOPE', rejected: ['gone@x.com'] })).toBe('The mail server refused gone@x.com.')
  })
})

describe('settings', () => {
  it('fills every default from nothing', () => {
    const s = InvoiceSettings.parse({})
    expect(s.firm.name).toBe('Jacover Law')
    expect(s.layout).toMatchObject({ font: 'sans', header: 'left', timeDetail: 'itemized', showRate: true })
    expect(s.termsDays).toBe(30)
    expect(EmailSettings.parse({})).toMatchObject({ port: 587, security: 'starttls', bccSelf: true })
  })
  it('rejects a colour that is not a hex colour and a bad sender address', () => {
    expect(InvoiceSettings.safeParse({ layout: { accentColor: 'orange' } }).success).toBe(false)
    expect(EmailSettings.safeParse({ fromAddress: 'nope' }).success).toBe(false)
  })
  it('shows an issued invoice as Sent only once it has been emailed', () => {
    const base = { status: 'issued' as const, dueOn: '2026-12-31', totalCents: 1000, paidCents: 0 }
    expect(invoiceState({ ...base, sentAt: null }, '2026-12-15').label).toBe('Issued')
    expect(invoiceState({ ...base, sentAt: '2026-12-02T10:00:00Z' }, '2026-12-15').label).toBe('Sent')
  })
})

describe('invoice PDF', () => {
  it('draws a one-page invoice in either typeface and names the file after the firm', async () => {
    for (const font of ['sans', 'serif'] as const) {
      const pdf = await renderInvoicePdf(SAMPLE_INVOICE, InvoiceSettings.parse({ layout: { font, header: 'center', timeDetail: 'summary' } }), fonts(font))
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
      expect(pages(pdf)).toBe(1)
    }
    expect(invoiceFileName({ number: '1042' }, 'Jacover Law, LLC')).toBe('Jacover-Law-LLC-Invoice-1042.pdf')
    expect(invoiceFileName({ number: null }, '')).toBe('Invoice-Draft-invoice.pdf')
  })
  it('runs long invoices onto more pages, and survives an unreadable logo', async () => {
    const lines = Array.from({ length: 120 }, (_, i) => ({ ...SAMPLE_INVOICE.lines[i % 3]!, description: `Entry ${i}. ${SAMPLE_INVOICE.lines[i % 3]!.description}` }))
    const settings = InvoiceSettings.parse({ text: { footer: 'Footer text', paymentInstructions: 'Pay by check.\n\nOr by wire.' } })
    const pdf = await renderInvoicePdf({ ...SAMPLE_INVOICE, lines }, settings, fonts('sans'), { mime: 'image/png', data: Buffer.from('not an image') })
    expect(pages(pdf)).toBeGreaterThan(2)
  })
  it('shows the matter number or the matter name on the Matter line, as set', () => {
    const inv = { matterNumber: '42', matterTitle: 'EXAMPLE word mark' }
    expect(InvoiceSettings.parse({}).layout.matterShows).toBe('number')
    expect(matterLine(inv, { showMatterNumber: true, matterShows: 'number' })).toBe('42')
    expect(matterLine(inv, { showMatterNumber: true, matterShows: 'name' })).toBe('EXAMPLE word mark')
    expect(matterLine(inv, { showMatterNumber: false, matterShows: 'name' })).toBeNull()
    expect(matterLine({ ...inv, matterNumber: '' }, { showMatterNumber: true, matterShows: 'number' })).toBeNull()
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('invoice settings and email against the database', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let matterId: string
  let companyId: string
  let invoiceId: string

  beforeAll(async () => {
    process.env.NUXT_SECRETS_KEY ||= randomBytes(32).toString('base64')
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    const [company] = await db.insert(contacts).values({ type: 'company', displayName: 'Halcyon Robotics, Inc.', companyName: 'Halcyon Robotics, Inc.', address: '200 W Main St\nChicago, IL 60601' }).returning()
    companyId = company!.id
    const [status] = await db.select().from(matterStatuses).limit(1)
    const [matter] = await db.insert(matters).values({ clientId: companyId, statusId: status!.id, openedOn: '2026-11-01', number: '2026-0001', title: 'HALCYON word mark', billingMode: 'hourly', hourlyRateCents: 45000 }).returning()
    matterId = matter!.id
    await db.insert(timeEntries).values({ matterId, userId, rateCents: 45000, workedOn: '2026-11-03', minutes: 120, description: 'Draft application' })
    await db.insert(expenses).values({ matterId, userId, incurredOn: '2026-11-04', amountCents: 35000, description: 'USPTO filing fee' })
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('numbers from the chosen starting point and uses the chosen payment terms', async () => {
    expect(await peekNextInvoiceNumber(db)).toBe(1001)
    await putSetting(db, 'invoice', InvoiceSettings.parse({ termsDays: 15, firm: { name: 'Jacover Law', phone: '312-555-0100' }, text: { paymentInstructions: 'Checks payable to Jacover Law.' } }))
    await db.transaction(tx => setNextInvoiceNumber(tx, 5200))
    expect(await peekNextInvoiceNumber(db)).toBe(5200)

    const draft = await db.transaction(tx => createDraft(tx, { matterId }, userId))
    const issued = await db.transaction(tx => issueInvoice(tx, draft.id, '2026-12-01'))
    invoiceId = issued.id
    expect(issued).toMatchObject({ number: '5200', issuedOn: '2026-12-01', dueOn: '2026-12-16', totalCents: 125000 })
    expect(await peekNextInvoiceNumber(db)).toBe(5201)
  })

  it('refuses to move numbering back onto a number already used', async () => {
    await expect(db.transaction(tx => setNextInvoiceNumber(tx, 5200))).rejects.toThrow(/5200 already exists/)
    await expect(db.transaction(tx => setNextInvoiceNumber(tx, 100))).rejects.toThrow(/higher/)
    await db.transaction(tx => setNextInvoiceNumber(tx, 6000))
    expect(await peekNextInvoiceNumber(db)).toBe(6000)
  })

  it('falls back to defaults when stored settings no longer fit', async () => {
    await putSetting(db, 'email', { port: 'abc' })
    expect((await loadEmailSettings(db)).port).toBe(587)
  })

  it('keeps the mail password encrypted and apart from the settings', async () => {
    await saveSmtpPassword(db, 'app-password-123')
    const raw = await db.execute<{ secrets_enc: string }>(sql`select secrets_enc from integrations where key = 'smtp'`)
    expect(raw[0]!.secrets_enc).not.toContain('app-password-123')
    expect(await loadSmtpPassword(db)).toBe('app-password-123')
    await saveSmtpPassword(db, null)
    expect(await loadSmtpPassword(db)).toBeNull()
  })

  it('puts the standard templates in place once, and never again after one is deleted', async () => {
    await ensureTemplates(db)
    const first = await listTemplates(db)
    expect(first.map(t => `${t.kind}:${t.name}`)).toEqual(['invoice:New invoice', 'receipt:Payment received', 'reminder:Friendly reminder', 'reminder:Past due notice', 'statement:Unpaid invoices'])
    await db.delete(emailTemplates).where(eq(emailTemplates.name, 'Past due notice'))
    expect(await listTemplates(db)).toHaveLength(4)
  })

  it('writes the email for an invoice from the template', async () => {
    const settings = await loadInvoiceSettings(db)
    const d = await draftEmail(db, invoiceId, 'invoice', null, settings, '2026-12-01')
    expect(d.blocker).toBeNull()
    expect(d.to).toEqual([])
    expect(d.subject).toBe('Invoice 5200 from Jacover Law')
    expect(d.body).toContain('Hello Halcyon Robotics, Inc.,')
    expect(d.body).toContain('The amount due is $1,250.00, payable by December 16, 2026.')
    expect(d.body).toContain('Checks payable to Jacover Law.')
    expect(d.body).not.toMatch(/\{\{/)
  })

  it('sends to the client, or to the billing contact on the matter when the client has no address', async () => {
    const [person] = await db.insert(contacts).values({ type: 'person', firstName: 'Dana', lastName: 'Okafor', displayName: 'Dana Okafor', email: 'Dana@Halcyon.example' }).returning()
    await db.insert(matterContacts).values({ matterId, contactId: person!.id, role: 'Billing contact' })
    expect((await recipientsFor(db, await loadInvoice(db, invoiceId))).to).toEqual(['dana@halcyon.example'])
    await db.update(contacts).set({ email: 'ap@halcyon.example' }).where(eq(contacts.id, companyId))
    expect((await recipientsFor(db, await loadInvoice(db, invoiceId))).to).toEqual(['ap@halcyon.example'])
  })

  it('counts days overdue and reports the latest payment', async () => {
    await db.insert(payments).values({ invoiceId, receivedOn: '2026-12-20', amountCents: 25000, method: 'check' })
    await db.transaction(tx => recalcInvoice(tx, invoiceId))
    const v = mergeValues(await loadInvoice(db, invoiceId), await loadInvoiceSettings(db), '2027-01-05')
    expect(v).toMatchObject({ days_overdue: '20', balance_due: '$1,000.00', amount_paid: '$250.00', last_payment_amount: '$250.00', last_payment_date: 'December 20, 2026', firm_phone: '312-555-0100' })
    expect(mergeValues(await loadInvoice(db, invoiceId), await loadInvoiceSettings(db), '2026-12-10').days_overdue).toBe('0')
  })

  it('says why an invoice cannot be emailed', async () => {
    const d = await loadInvoice(db, invoiceId)
    expect(emailBlocker(d, 'reminder')).toBeNull()
    expect(emailBlocker({ ...d, invoice: { ...d.invoice, status: 'draft' } }, 'invoice')).toMatch(/Issue/)
    expect(emailBlocker({ ...d, invoice: { ...d.invoice, status: 'paid' } }, 'reminder')).toMatch(/already paid/)
    expect(emailBlocker({ ...d, invoice: { ...d.invoice, paidCents: 0 } }, 'receipt')).toMatch(/No payment/)
    expect(emailBlocker({ ...d, invoice: { ...d.invoice, status: 'void' } }, 'invoice')).toMatch(/void/)
  })

  it('records what was sent, with the PDF attached, and records failures too', async () => {
    const d = await loadInvoice(db, invoiceId)
    const pdf = await renderInvoicePdf(toPdfInvoice(d), await loadInvoiceSettings(db), fonts('sans'))
    const outbox: OutgoingMail[] = []
    const base = { invoiceId, kind: 'invoice' as const, templateName: 'New invoice', to: ['ap@halcyon.example'], cc: [], subject: 'Invoice 5200', body: 'Attached.', attachment: { filename: 'Jacover-Law-Invoice-5200.pdf', content: pdf }, userId }

    const ok = await sendAndLog(db, async (m) => { outbox.push(m) }, base)
    expect(ok.status).toBe('sent')
    expect(outbox[0]!.attachments![0]).toMatchObject({ filename: 'Jacover-Law-Invoice-5200.pdf', contentType: 'application/pdf' })
    expect(outbox[0]!.attachments![0]!.content.subarray(0, 5).toString()).toBe('%PDF-')

    const bad = await sendAndLog(db, async () => { throw Object.assign(new Error('nope'), { code: 'EAUTH' }) }, { ...base, kind: 'reminder' })
    expect(bad).toMatchObject({ status: 'failed', error: 'The mail server refused the username or password.' })

    const log = await db.select().from(emailLog).where(eq(emailLog.invoiceId, invoiceId))
    expect(log.map(l => `${l.kind}:${l.status}`).sort()).toEqual(['invoice:sent', 'reminder:failed'])
    expect((await loadInvoice(db, invoiceId)).emails).toHaveLength(2)
  })

  it('writes one reminder per client covering all of their unpaid invoices', async () => {
    const [status] = await db.select().from(matterStatuses).limit(1)
    const [second] = await db.insert(matters).values({ clientId: companyId, statusId: status!.id, openedOn: '2026-11-01', number: '2026-0002', title: 'HALCYON logo', billingMode: 'hourly', hourlyRateCents: 45000 }).returning()
    await db.insert(timeEntries).values({ matterId: second!.id, userId, rateCents: 45000, workedOn: '2026-11-05', minutes: 60, description: 'Search' })
    const other = await db.transaction(async (tx) => {
      const inv = await createDraft(tx, { matterId: second!.id }, userId)
      return await issueInvoice(tx, inv.id, '2026-12-02')
    })
    // A client with nothing owed is left out; so is a paid invoice for the same client.
    const [paidClient] = await db.insert(contacts).values({ type: 'company', displayName: 'Northwind LLC', companyName: 'Northwind LLC', email: 'ap@northwind.example' }).returning()
    const [third] = await db.insert(matters).values({ clientId: paidClient!.id, statusId: status!.id, openedOn: '2026-11-01', number: '2026-0003', title: 'NORTHWIND', billingMode: 'hourly', hourlyRateCents: 45000 }).returning()
    await db.insert(timeEntries).values({ matterId: third!.id, userId, rateCents: 45000, workedOn: '2026-11-05', minutes: 60, description: 'Search' })
    const paid = await db.transaction(async (tx) => {
      const inv = await createDraft(tx, { matterId: third!.id }, userId)
      const issued = await issueInvoice(tx, inv.id, '2026-12-02')
      await tx.insert(payments).values({ invoiceId: inv.id, receivedOn: '2026-12-03', amountCents: 45000, method: 'check' })
      await recalcInvoice(tx, inv.id)
      return issued
    })

    const owing = await outstandingByClient(db)
    expect(owing.map(c => `${c.clientName}:${c.invoices.length}:${c.balanceCents}`)).toEqual(['Halcyon Robotics, Inc.:2:145000'])

    const plans = await buildCombinedReminders(db, [invoiceId, other.id, paid.id], STATEMENT_TEMPLATE, await loadInvoiceSettings(db), '2027-01-05')
    expect(plans.map(p => p.clientName)).toEqual(['Halcyon Robotics, Inc.', 'Northwind LLC'])
    const [halcyon, northwind] = plans
    expect(northwind!.problem).toMatch(/Nothing is owed/)
    expect(halcyon).toMatchObject({ problem: null, to: 'ap@halcyon.example', totalCents: 145000 })
    expect(halcyon!.invoices.map(i => i.number)).toEqual(['5200', other.number])
    expect(halcyon!.body).toContain('Invoice 5200 (HALCYON word mark), due Dec 16, 2026: $1,000.00')
    expect(halcyon!.body).toContain(`Invoice ${other.number} (HALCYON logo)`)
    expect(halcyon!.body).toContain('Total due: $1,450.00')
    expect(halcyon!.body).not.toMatch(/\{\{/)

    // One message, both PDFs, and a record against each invoice so each shows as reminded.
    const outbox: OutgoingMail[] = []
    const file = (n: string) => ({ filename: `Invoice-${n}.pdf`, content: Buffer.from('%PDF-') })
    await sendAndLog(db, async (m) => { outbox.push(m) }, {
      invoiceId, moreInvoiceIds: [other.id], kind: 'reminder', templateName: 'Unpaid invoices', to: ['ap@halcyon.example'], cc: [],
      subject: halcyon!.subject, body: halcyon!.body, attachment: file('5200'), moreAttachments: [file(other.number!)], userId
    })
    expect(outbox).toHaveLength(1)
    expect(outbox[0]!.attachments!.map(a => a.filename)).toEqual(['Invoice-5200.pdf', `Invoice-${other.number}.pdf`])
    const after = await outstandingByClient(db)
    expect(after[0]!.invoices.map(i => i.reminders)).toEqual([1, 1])
  })

  it('sends to the client\'s chosen people, and a matter can have its own', async () => {
    const [cfo] = await db.insert(contacts).values({ type: 'person', firstName: 'Riya', lastName: 'Shah', displayName: 'Riya Shah', email: 'Riya@Halcyon.example', companyId, jobTitle: 'CFO' }).returning()
    const [gc] = await db.insert(contacts).values({ type: 'person', firstName: 'Lee', lastName: 'Park', displayName: 'Lee Park', email: 'lee@halcyon.example', companyId }).returning()
    const [noEmail] = await db.insert(contacts).values({ type: 'person', firstName: 'No', lastName: 'Mail', displayName: 'No Mail', companyId }).returning()

    // People at the company are offered, with the client first.
    const offered = await recipientCandidates(db, companyId)
    expect(offered[0]).toMatchObject({ contactId: companyId, note: 'Client', email: 'ap@halcyon.example' })
    expect(offered.map(c => c.name)).toContain('Riya Shah')
    expect(offered.map(c => c.name)).not.toContain('No Mail')

    // The client's list replaces the client's own address; duplicates collapse.
    await saveRecipientList(db, { clientId: companyId }, [
      { contactId: cfo!.id, cc: false },
      { email: 'AP@halcyon.example', cc: false },
      { contactId: gc!.id, cc: true },
      { contactId: noEmail!.id, cc: true },
      { contactId: cfo!.id, cc: true }
    ])
    expect((await loadRecipientList(db, { clientId: companyId })).map(r => `${r.cc ? 'cc' : 'to'}:${r.email}`))
      .toEqual(['to:riya@halcyon.example', 'to:ap@halcyon.example', 'cc:lee@halcyon.example', 'cc:null'])
    const first = await draftEmail(db, invoiceId, 'reminder', null, await loadInvoiceSettings(db), '2027-01-05')
    expect(first).toMatchObject({ to: ['riya@halcyon.example', 'ap@halcyon.example'], cc: ['lee@halcyon.example'], recipientSource: 'client' })

    // Only Cc people: they are addressed instead.
    expect(splitRecipients([{ contactId: null, name: null, email: 'a@x.com', cc: true }])).toEqual({ to: ['a@x.com'], cc: [] })

    // The logo matter is billed to someone else: its own list, and its own reminder.
    const [logo] = await db.select().from(matters).where(eq(matters.number, '2026-0002'))
    await saveRecipientList(db, { matterId: logo!.id }, [{ email: 'marketing@halcyon.example', cc: false }, { contactId: cfo!.id, cc: true }])
    const owed = await outstandingByClient(db)
    const halcyonOwed = owed.find(c => c.clientId === companyId)!
    expect(halcyonOwed).toMatchObject({ email: 'riya@halcyon.example, ap@halcyon.example', cc: 'lee@halcyon.example' })
    const ids = halcyonOwed.invoices.map(i => i.id)
    const plans = await buildCombinedReminders(db, ids, STATEMENT_TEMPLATE, await loadInvoiceSettings(db), '2027-01-05')
    expect(plans.map(p => `${p.to} | ${p.cc} | ${p.invoices.map(i => i.matterTitle).join(',')}`)).toEqual([
      'riya@halcyon.example, ap@halcyon.example | lee@halcyon.example | HALCYON word mark',
      'marketing@halcyon.example | riya@halcyon.example | HALCYON logo'
    ])
    expect(new Set(plans.map(p => p.key)).size).toBe(2)

    // Clearing the matter's list puts it back on the client's, and one reminder again.
    await saveRecipientList(db, { matterId: logo!.id }, [])
    expect(await buildCombinedReminders(db, ids, STATEMENT_TEMPLATE, await loadInvoiceSettings(db), '2027-01-05')).toHaveLength(1)

    // Deleting a contact takes them off the list.
    await db.delete(contacts).where(eq(contacts.id, noEmail!.id))
    expect(await loadRecipientList(db, { clientId: companyId })).toHaveLength(3)
  })
})
