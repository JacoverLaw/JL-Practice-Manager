import { and, eq, inArray, ne } from 'drizzle-orm'
import { contacts, expenses, invoiceLines, invoices, matters, timeEntries, users } from '../db/schema'
import { LedesClient, defaultTimekeeper, ledesFile, ledesRows, suggestClientId, suggestExpenseCode } from '#shared/ledes'
import type { LedesInvoice, LedesUpdate, Timekeeper } from '#shared/ledes'
import type { z } from 'zod'
import { loadInvoice, lockInvoice } from './billing'
import { loadInvoiceSettings } from './settings'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

const fail = (statusCode: number, statusMessage: string) => {
  const make = (globalThis as any).createError as undefined | ((o: object) => Error)
  return make ? make({ statusCode, statusMessage }) : Object.assign(new Error(statusMessage), { statusCode, statusMessage })
}

/** Everyone whose time can be billed, as LEDES files name them: as set up, or from their user name. */
export async function loadTimekeepers(db: Db | Tx) {
  const { ledes } = await loadInvoiceSettings(db)
  const people = await db.select({ id: users.id, name: users.name }).from(users).where(ne(users.role, 'accountant')).orderBy(users.createdAt)
  return people.map((u) => {
    const set = ledes.timekeepers.find(t => t.userId === u.id)
    return { userId: u.id, name: u.name, ...(set ? { id: set.id, lastName: set.lastName, firstName: set.firstName, classification: set.classification } : defaultTimekeeper(u.name)) }
  })
}

/** An invoice as its LEDES file will describe it, with an expense code suggested where none is chosen yet. */
export async function loadLedesInvoice(db: Db | Tx, id: string): Promise<LedesInvoice> {
  const inv = await loadInvoice(db, id)
  const settings = await loadInvoiceSettings(db)
  const keepers = await loadTimekeepers(db)
  const [more] = await db.select({ ledes: contacts.ledes, reference: matters.clientReference, responsibleUserId: matters.responsibleUserId })
    .from(invoices).innerJoin(matters, eq(matters.id, invoices.matterId)).innerJoin(contacts, eq(contacts.id, invoices.clientId)).where(eq(invoices.id, id)).limit(1)
  const behind = await db.select({ lineId: invoiceLines.id, userId: timeEntries.userId, category: expenses.category }).from(invoiceLines)
    .leftJoin(timeEntries, eq(timeEntries.id, invoiceLines.timeEntryId))
    .leftJoin(expenses, eq(expenses.id, invoiceLines.expenseId))
    .where(eq(invoiceLines.invoiceId, id))
  const source = new Map(behind.map(b => [b.lineId, b]))
  const keeper = (userId: string | null | undefined): Timekeeper | null => {
    // Work with no person behind it, like a flat fee, goes under the matter's lawyer, else the firm's first user.
    const k = keepers.find(k => k.userId === userId) ?? keepers.find(k => k.userId === more!.responsibleUserId) ?? keepers[0]
    return k ? { id: k.id, lastName: k.lastName, firstName: k.firstName, classification: k.classification } : null
  }
  const client = LedesClient.parse(more!.ledes ?? {})
  return {
    number: inv.invoice.number,
    status: inv.invoice.status,
    issuedOn: inv.invoice.issuedOn,
    billedCents: inv.invoice.totalCents + inv.invoice.creditedCents,
    discountCents: inv.invoice.discountCents,
    discountNote: inv.invoice.discountNote,
    matterNumber: inv.matterNumber,
    matterTitle: inv.matterTitle,
    clientMatterId: more!.reference ?? '',
    clientName: inv.clientName,
    clientAddress: inv.clientAddress,
    client: { ...client, clientId: client.clientId || suggestClientId(inv.clientName) },
    firm: { id: settings.ledes.firmId, name: settings.firm.name, address: settings.firm.address },
    lines: inv.lines.map(l => ({
      id: l.id, kind: l.kind, date: l.date, description: l.description, minutes: l.minutes, rateCents: l.rateCents, amountCents: l.amountCents,
      taskCode: l.taskCode, activityCode: l.activityCode,
      expenseCode: l.kind === 'expense' ? l.expenseCode ?? suggestExpenseCode(source.get(l.id)?.category) : null,
      timekeeper: l.kind === 'time' || l.kind === 'flat_fee' ? keeper(source.get(l.id)?.userId) : null
    }))
  }
}

/** Keeps the codes on the lines, the client's file details, and the client's number for the matter. Amounts never change. */
export async function saveLedes(tx: Tx, id: string, input: z.output<typeof LedesUpdate>) {
  const inv = await lockInvoice(tx, id)
  const own = await tx.select({ id: invoiceLines.id }).from(invoiceLines).where(eq(invoiceLines.invoiceId, id))
  const ids = new Set(own.map(l => l.id))
  if (input.lines.some(l => !ids.has(l.id))) throw fail(409, 'The lines on this invoice have changed. Close this and open it again.')
  for (const l of input.lines) {
    await tx.update(invoiceLines).set({ taskCode: l.taskCode, activityCode: l.activityCode, expenseCode: l.expenseCode })
      .where(and(eq(invoiceLines.id, l.id), eq(invoiceLines.invoiceId, id)))
  }
  await tx.update(contacts).set({ ledes: input.client, updatedAt: new Date() }).where(eq(contacts.id, inv.clientId))
  await tx.update(matters).set({ clientReference: input.clientMatterId || null, updatedAt: new Date() }).where(eq(matters.id, inv.matterId))
}

/** The file for one invoice, or for several of the same client together. Refuses anything a portal would reject. */
export async function exportLedes(db: Db | Tx, ids: string[]) {
  const picked = await db.select({ id: invoices.id, clientId: invoices.clientId, number: invoices.number }).from(invoices).where(inArray(invoices.id, ids)).orderBy(invoices.issuedOn, invoices.number)
  if (picked.length !== new Set(ids).size) throw fail(404, 'Invoice not found')
  if (new Set(picked.map(p => p.clientId)).size > 1) throw fail(409, 'A LEDES file goes to one client. Choose invoices for a single client.')
  const list: LedesInvoice[] = []
  for (const p of picked) list.push(await loadLedesInvoice(db, p.id))
  const format = list[0]!.client.format
  const done = list.map(i => ledesRows(i))
  const named = (i: number, message: string) => list.length > 1 ? `Invoice ${list[i]!.number ?? '(draft)'}: ${message}` : message
  const errors = done.flatMap((d, i) => d.problems.filter(p => p.level === 'error').map(p => named(i, p.message)))
  if (errors.length) throw fail(409, errors.slice(0, 3).join(' ') + (errors.length > 3 ? ` And ${errors.length - 3} more.` : ''))
  const numbers = list.map(i => (i.number ?? '').replace(/[^A-Za-z0-9-]+/g, '-'))
  return {
    filename: `LEDES${format}-${numbers.length > 1 ? `${numbers[0]}-to-${numbers.at(-1)}` : numbers[0]}.txt`,
    content: ledesFile(format, done.flatMap(d => d.rows)),
    format,
    numbers,
    warnings: done.flatMap((d, i) => d.problems.map(p => named(i, p.message)))
  }
}
