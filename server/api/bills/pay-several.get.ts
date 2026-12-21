import { z } from 'zod'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { billLines, bills, contacts, vendorPaymentOrders } from '../../db/schema'

const Query = z.object({ ids: z.string().transform(v => v.split(',').filter(Boolean)).pipe(z.array(z.string().uuid()).min(1).max(50)) })

/**
 * What paying several expenses with one payment would look like: what is
 * left to pay on each, what it can be paid from, and whether BILL and Wise
 * can pay them all at once (one vendor, linked there).
 */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { ids } = await getValidatedQuery(event, Query.parse)
  const db = useDb()
  const rows = await db.select({
    id: bills.id, vendorId: bills.vendorId, vendor: contacts.displayName, number: bills.number, billedOn: bills.billedOn, dueOn: bills.dueOn,
    status: bills.status, totalCents: bills.totalCents, paidCents: bills.paidCents, markedPaidOn: bills.markedPaidOn, currency: bills.currency, foreignTotal: bills.foreignTotal,
    billVendorId: contacts.billVendorId, wiseRecipientId: contacts.wiseRecipientId,
    pendingCents: sql<number>`(select coalesce(sum(o.amount_cents), 0)::int from ${vendorPaymentOrders} o where o.bill_id = ${bills.id} and o.status in ('scheduled', 'processing'))`.mapWith(Number),
    onMatter: sql<boolean>`exists (select 1 from ${billLines} l where l.bill_id = ${bills.id} and l.matter_id is not null)`
  }).from(bills).innerJoin(contacts, eq(contacts.id, bills.vendorId)).where(and(inArray(bills.id, ids), eq(bills.status, 'open')))
  const list = ids.map(id => rows.find(r => r.id === id)).filter(r => !!r).map(r => ({
    id: r.id, vendorId: r.vendorId, vendor: r.vendor, number: r.number, billedOn: r.billedOn, dueOn: r.dueOn, markedPaidOn: r.markedPaidOn, onMatter: r.onMatter,
    owedCents: r.totalCents - r.paidCents, unsentCents: r.totalCents - r.paidCents - r.pendingCents, scheduled: r.pendingCents > 0,
    currency: r.currency, foreignTotal: r.foreignTotal == null ? null : Number(r.foreignTotal), estimated: r.currency !== 'USD' && r.paidCents === 0
  }))
  const oneVendor = new Set(rows.map(r => r.vendorId)).size === 1 ? rows[0] ?? null : null

  const bc = await loadBillCom(db)
  const bill = bc.secrets
    ? {
        connected: true, ready: billComReady(bc), trustedUntil: trustedUntil(bc), environment: bc.settings.environment,
        unlinked: [...new Set(rows.filter(r => !r.billVendorId).map(r => r.vendor))]
      }
    : { connected: false }

  const wc = await loadWise(db)
  let wise: { connected: boolean, ready?: boolean, environment?: string, recipient?: Awaited<ReturnType<typeof getWiseRecipient>> | null, balanceCents?: number | null } = { connected: !!wc.secrets }
  if (wc.secrets && oneVendor) {
    wise = { connected: true, ready: wiseReady(wc), environment: wc.settings.environment, recipient: null, balanceCents: null }
    if (wiseReady(wc) && oneVendor.wiseRecipientId) {
      const { api, paths } = wiseSession(wc)
      const [recipient, balances] = await Promise.all([
        getWiseRecipient(api, paths, oneVendor.wiseRecipientId).catch(() => null),
        wiseBalances(api, paths, wc.settings.profileId!).catch(() => [])
      ])
      wise = { ...wise, recipient, balanceCents: balances.find(b => b.id === wc.settings.balanceId)?.valueCents ?? null }
    }
  }
  return { today: firmToday(), sources: await billPaySources(db), bills: list, oneVendor: oneVendor ? { id: oneVendor.vendorId, name: oneVendor.vendor } : null, bill, wise }
})
