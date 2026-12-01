import { eq } from 'drizzle-orm'
import { contacts, matters } from '../db/schema'
import { formatCents } from '#shared/practice'
import { TRUST_KIND_LABEL } from '#shared/trust'
import type { Report } from './reportPdf'

type Db = ReturnType<typeof useDb>

const longDay = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' })
const shortDay = new Intl.DateTimeFormat('en-US', { month: 'numeric', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const at = (d: string, f = shortDay) => f.format(new Date(`${d}T00:00:00Z`))
const money = (cents: number) => cents < 0 ? `(${formatCents(-cents)})` : formatCents(cents)
const stamp = () => `Printed ${new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Chicago' }).format(new Date())}.`

/** The three-way reconciliation report for one bank statement. */
export function reconciliationReport(view: Awaited<ReturnType<typeof loadReconciliation>>, firmName: string): Report {
  const rec = view.reconciliation
  const entryRow = (e: { date: string, kind: string, party: string, reference: string | null, clientName: string, matterTitle: string, amountCents: number }) =>
    [at(e.date), [TRUST_KIND_LABEL[e.kind], e.party, e.reference ? `Ref ${e.reference}` : ''].filter(Boolean).join(' · '), `${e.clientName} · ${e.matterTitle}`, money(e.amountCents)]
  const entryCols = [{ label: 'DATE', width: 12 }, { label: 'ENTRY', width: 34 }, { label: 'CLIENT MATTER', width: 38 }, { label: 'AMOUNT', width: 16, align: 'right' as const }]
  const cleared = view.entries.filter(e => e.cleared)
  return {
    firmName,
    title: 'Trust account reconciliation',
    subtitle: `IOLTA statement ending ${at(rec.statementDate, longDay)}${rec.status === 'draft' ? ' · IN PROGRESS, NOT COMPLETED' : ''}`,
    sections: [
      { heading: 'Three-way reconciliation', facts: [
        { label: 'Ending balance on the bank statement', value: money(view.statementCents) },
        { label: 'Plus deposits not yet on the statement', value: money(view.outstandingInCents) },
        { label: 'Less payments not yet on the statement', value: money(-view.outstandingOutCents) },
        { label: '1. Adjusted bank balance', value: money(view.adjustedBankCents), bold: true, rule: true },
        { label: '2. Trust ledger balance', value: money(view.bookCents), bold: true },
        { label: '3. Total of client matter balances', value: money(view.ledgerCents), bold: true },
        { label: view.agrees ? 'All three agree.' : 'Difference between bank and ledger', value: view.agrees ? '' : money(view.differenceCents), rule: true }
      ] },
      { heading: 'Client matter balances', columns: [{ label: 'CLIENT', width: 42 }, { label: 'MATTER', width: 42 }, { label: 'HELD IN TRUST', width: 16, align: 'right' }],
        rows: view.matters.map(m => [m.clientName, m.matterTitle, money(m.balanceCents)]), total: ['Total', '', money(view.ledgerCents)], empty: 'No matter held money on this date.' },
      { heading: 'Outstanding: recorded but not yet on the statement', columns: entryCols, rows: (view.outstanding as Parameters<typeof entryRow>[0][]).map(entryRow), empty: 'Nothing outstanding.' },
      { heading: 'Cleared on this statement', columns: entryCols, rows: cleared.map(entryRow), empty: 'Nothing cleared.' }
    ],
    footer: [rec.notes, rec.completedAt ? `Completed ${longDay.format(rec.completedAt)}.` : '', stamp()].filter(Boolean).join('  ')
  }
}

/** One matter's trust ledger, oldest entry first, with the balance after each. */
export async function matterLedgerReport(db: Db, matterId: string, firmName: string): Promise<Report & { fileName: string }> {
  const [matter] = await db.select({ title: matters.title, number: matters.number, client: contacts.displayName })
    .from(matters).innerJoin(contacts, eq(contacts.id, matters.clientId)).where(eq(matters.id, matterId)).limit(1)
  if (!matter) throw createError({ statusCode: 404, statusMessage: 'Matter not found' })
  const rows = (await trustEntries(db, { matterId, limit: 5000 })).reverse()
  const balance = rows.at(-1)?.balanceCents ?? 0
  return {
    fileName: `Trust-ledger-matter-${matter.number}.pdf`,
    firmName,
    title: 'Client trust ledger',
    subtitle: `${matter.client} · ${matter.title} (matter ${matter.number})`,
    sections: [
      { facts: [{ label: `Balance held in trust on ${at(firmToday(), longDay)}`, value: money(balance), bold: true }] },
      { columns: [{ label: 'DATE', width: 11 }, { label: 'ENTRY', width: 22 }, { label: 'FOR', width: 28 }, { label: 'IN', width: 13, align: 'right' }, { label: 'OUT', width: 13, align: 'right' }, { label: 'BALANCE', width: 13, align: 'right' }],
        rows: rows.map(r => [
          at(r.date),
          [TRUST_KIND_LABEL[r.kind] + (r.reversedById ? ' (reversed)' : ''), r.party, r.reference ? `Ref ${r.reference}` : ''].filter(Boolean).join(' · '),
          r.memo,
          r.amountCents > 0 ? formatCents(r.amountCents) : '',
          r.amountCents < 0 ? formatCents(-r.amountCents) : '',
          money(r.balanceCents)
        ]),
        empty: 'No money has been held in trust for this matter.' }
    ],
    footer: stamp()
  }
}
