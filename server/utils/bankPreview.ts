import { and, asc, eq, isNotNull } from 'drizzle-orm'
import { contacts, expenseFiles, expenses, invoices, journalEntries, journalLines, ledgerAccounts, matters, payments } from '../db/schema'
import { formatCents } from '#shared/practice'
import type { BankPreview } from '#shared/bank'
import { loadInvoice } from './billing'
import { loadBill } from './bills'
import { ledgerFail } from './ledger'

type Db = ReturnType<typeof useDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

const money = (c: number) => formatCents(c)
const day = (d: string | Date | null | undefined) => d ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(typeof d === 'string' ? `${d.slice(0, 10)}T00:00:00Z` : d)) : '—'
const SOURCE: Record<string, string> = { trust: 'Trust', payment: 'Invoice payment', manual: 'Entered by hand', bank: 'From the bank', bill: 'Expense payment', payroll: 'Payroll' }
const METHOD: Record<string, string> = { check: 'Check', ach: 'ACH or Zelle', card: 'Card', wire: 'Wire', other: 'Other', trust: 'From trust', online: 'Online' }

/**
 * A short read-only view of something a bank line could be matched to or pay:
 * an invoice, a vendor expense (bill), a cost on a matter, or an entry already
 * in the books. Shown in a window from the Bank tab, so it can be checked
 * before it is ticked.
 */
export async function bankPreview(db: Db | Tx, kind: BankPreview['kind'], id: string, canSeeBilling: boolean): Promise<BankPreview> {
  if (kind === 'invoice') {
    const inv = await loadInvoice(db, id)
    const i = inv.invoice
    return {
      kind,
      title: `Invoice ${i.number ?? '(draft)'}`,
      subtitle: `${inv.clientName} · ${inv.matterNumber} ${inv.matterTitle}`,
      amountCents: i.totalCents,
      facts: [
        { label: 'Status', value: i.status[0]!.toUpperCase() + i.status.slice(1) },
        { label: 'Issued', value: day(i.issuedOn) },
        { label: 'Due', value: day(i.dueOn) },
        { label: 'Total', value: money(i.totalCents) },
        { label: 'Paid', value: money(i.paidCents) },
        ...(i.creditedCents ? [{ label: 'Credited', value: money(i.creditedCents) }] : []),
        { label: 'Still owed', value: money(i.totalCents - i.paidCents - i.creditedCents), strong: true }
      ],
      tables: [
        { title: 'Lines', columns: ['Date', 'Description', 'Hours', 'Amount'], rows: inv.lines.map(l => [day(l.date), l.description, l.minutes ? (l.minutes / 60).toFixed(2) : '', money(l.amountCents)]) },
        ...(inv.payments.length ? [{ title: 'Payments', columns: ['Received', 'How', 'Reference', 'Amount'], rows: inv.payments.map(p => [day(p.receivedOn), METHOD[p.method] ?? p.method, p.reference ?? '', money(p.amountCents)]) }] : [])
      ],
      files: [],
      pdfUrl: canSeeBilling && i.status !== 'draft' ? `/api/invoices/${id}/pdf` : null,
      openUrl: canSeeBilling ? `/billing/${id}` : null
    }
  }
  if (kind === 'bill') {
    const b = await loadBill(db, id)
    return {
      kind,
      title: `Expense from ${b.vendor}`,
      subtitle: [b.number ? `Their No. ${b.number}` : null, b.memo].filter(Boolean).join(' · '),
      amountCents: b.totalCents,
      facts: [
        { label: 'Status', value: b.status === 'open' ? (b.markedPaidOn ? `Marked paid ${day(b.markedPaidOn)}` : 'Unpaid') : b.status[0]!.toUpperCase() + b.status.slice(1) },
        { label: 'Dated', value: day(b.billedOn) },
        { label: 'Due', value: day(b.dueOn) },
        { label: 'Total', value: money(b.totalCents) },
        { label: 'Paid', value: money(b.paidCents) },
        { label: 'Still owed', value: money(b.totalCents - b.paidCents), strong: true }
      ],
      tables: [
        { title: 'Lines', columns: ['Account', 'Description', 'Matter', 'Amount'], rows: b.lines.map(l => [`${l.code} ${l.account}`, l.description ?? '', l.matter ?? '', money(l.amountCents)]) },
        ...(b.payments.length ? [{ title: 'Payments', columns: ['Paid', 'From', 'Reference', 'Amount'], rows: b.payments.map(p => [day(p.paidOn), p.from, p.reference ?? '', money(p.amountCents)]) }] : [])
      ],
      files: b.files.map(f => ({ id: f.id, fileName: f.fileName, contentType: f.contentType })),
      pdfUrl: null,
      openUrl: `/accounting?tab=bills&bill=${id}`
    }
  }
  if (kind === 'cost') {
    const [row] = await db.select({ e: expenses, matter: matters.title, matterNumber: matters.number, client: contacts.displayName })
      .from(expenses).innerJoin(matters, eq(matters.id, expenses.matterId)).innerJoin(contacts, eq(contacts.id, matters.clientId))
      .where(eq(expenses.id, id)).limit(1)
    if (!row) throw ledgerFail(404, 'That cost is no longer on the matter.')
    const [vendor] = row.e.vendorId ? await db.select({ name: contacts.displayName }).from(contacts).where(eq(contacts.id, row.e.vendorId)).limit(1) : []
    const [invoice] = row.e.invoiceId ? await db.select({ id: invoices.id, number: invoices.number }).from(invoices).where(eq(invoices.id, row.e.invoiceId)).limit(1) : []
    const files = await db.select({ id: expenseFiles.id, fileName: expenseFiles.fileName, contentType: expenseFiles.contentType }).from(expenseFiles).where(eq(expenseFiles.expenseId, id)).orderBy(asc(expenseFiles.createdAt))
    return {
      kind,
      title: row.e.description || 'Cost on a matter',
      subtitle: `${row.client} · ${row.matterNumber} ${row.matter}`,
      amountCents: row.e.amountCents,
      facts: [
        { label: 'Date', value: day(row.e.incurredOn) },
        { label: 'Vendor', value: vendor?.name ?? '—' },
        { label: 'Kind', value: row.e.kind === 'hard' ? 'Hard cost (paid out)' : 'Soft cost' },
        { label: 'Billable', value: row.e.billable ? 'Yes' : 'No' },
        ...(row.e.category ? [{ label: 'Category', value: row.e.category }] : []),
        { label: 'On invoice', value: invoice ? `Invoice ${invoice.number ?? '(draft)'}` : row.e.billedInClio ? 'Billed in Clio' : 'Not yet billed' },
        ...(row.e.clioId ? [{ label: 'From', value: 'Clio' }] : []),
        { label: 'Amount', value: money(row.e.amountCents), strong: true }
      ],
      tables: [],
      files,
      pdfUrl: null,
      openUrl: `/matters/${row.e.matterId}`
    }
  }
  // An entry already in the books.
  const [entry] = await db.select().from(journalEntries).where(eq(journalEntries.id, id)).limit(1)
  if (!entry) throw ledgerFail(404, 'That entry is no longer in the books.')
  const lines = await db.select({ code: ledgerAccounts.code, name: ledgerAccounts.name, debitCents: journalLines.debitCents, creditCents: journalLines.creditCents, matter: matters.title, client: contacts.displayName })
    .from(journalLines).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, journalLines.accountId))
    .leftJoin(matters, eq(matters.id, journalLines.matterId)).leftJoin(contacts, eq(contacts.id, journalLines.clientId))
    .where(eq(journalLines.entryId, id)).orderBy(asc(journalLines.creditCents))
  // A payment on an invoice says which invoice it paid.
  const [paid] = await db.select({ invoiceId: payments.invoiceId, number: invoices.number, method: payments.method, reference: payments.reference, client: contacts.displayName })
    .from(payments).innerJoin(invoices, eq(invoices.id, payments.invoiceId)).innerJoin(contacts, eq(contacts.id, invoices.clientId))
    .where(and(eq(payments.journalEntryId, id), isNotNull(payments.invoiceId))).limit(1)
  const total = lines.reduce((n, l) => n + l.debitCents, 0)
  return {
    kind,
    title: entry.memo || 'Entry in the books',
    subtitle: `${day(entry.date)} · ${SOURCE[entry.source] ?? entry.source}`,
    amountCents: total,
    facts: [
      { label: 'Date', value: day(entry.date) },
      { label: 'Made by', value: SOURCE[entry.source] ?? entry.source },
      ...(paid ? [{ label: 'Pays', value: `Invoice ${paid.number ?? ''} · ${paid.client}` }, { label: 'How', value: [METHOD[paid.method] ?? paid.method, paid.reference].filter(Boolean).join(' · ') }] : []),
      { label: 'Amount', value: money(total), strong: true }
    ],
    tables: [{ title: 'Lines', columns: ['Account', 'Matter', 'Debit', 'Credit'], rows: lines.map(l => [`${l.code} ${l.name}`, l.matter ? `${l.matter}${l.client ? ` (${l.client})` : ''}` : '', l.debitCents ? money(l.debitCents) : '', l.creditCents ? money(l.creditCents) : '']) }],
    files: [],
    pdfUrl: paid && canSeeBilling ? `/api/invoices/${paid.invoiceId}/pdf` : null,
    openUrl: paid && canSeeBilling ? `/billing/${paid.invoiceId}` : null
  }
}
