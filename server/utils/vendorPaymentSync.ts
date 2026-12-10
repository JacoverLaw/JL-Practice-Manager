import { and, eq, inArray, sql } from 'drizzle-orm'
import { vendorPaymentOrders } from '../db/schema'
import { bills } from '../db/schema'
import { billComSession, discoverBillPayments, loadBillCom, syncVendorPayments } from './billcom'
import { loadWise, syncWisePayments } from './wise'

let running: Promise<unknown> | null = null

type SyncResult = { checked: number, recorded: string[], problems: string[], found?: string[], skipped?: string }

/**
 * One check of BILL at a time, whether started by the timer or from the screen:
 * first for payments scheduled in BILL for bills added there from here, then
 * on every payment on its way. Skipped when there is nothing to ask about.
 */
async function checkBill(): Promise<SyncResult> {
  const db = useDb()
  const c = await loadBillCom(db)
  if (!c.secrets) return { checked: 0, recorded: [], problems: [], skipped: 'BILL is not connected.' }
  const [any_] = await db.select({ id: vendorPaymentOrders.id }).from(vendorPaymentOrders)
    .where(and(eq(vendorPaymentOrders.provider, 'bill'), inArray(vendorPaymentOrders.status, ['scheduled', 'processing', 'paid']), sql`coalesce(${vendorPaymentOrders.providerStatus}, '') not in ('CLEARED', 'DELIVERED')`)).limit(1)
  const [atBill] = await db.select({ id: bills.id }).from(bills).where(and(sql`${bills.status} = 'open'`, sql`${bills.billExternalId} is not null`)).limit(1)
  if (!any_ && !atBill) return { checked: 0, recorded: [], problems: [] }
  const { api } = await billComSession(c)
  const found = atBill ? await discoverBillPayments(db, api) : { found: [], problems: [] }
  const r = await syncVendorPayments(db, api, c.settings)
  return { ...r, found: found.found, problems: [...found.problems, ...r.problems] }
}

/** Every Wise transfer still being watched; nothing to do when Wise is not connected. */
async function checkWise(): Promise<SyncResult> {
  const db = useDb()
  const c = await loadWise(db)
  if (!c.secrets) return { checked: 0, recorded: [], problems: [] }
  return await syncWisePayments(db, c)
}

/** Both services, one check at a time. A failure with one does not stop the other. */
export async function runVendorPaymentSync() {
  if (running) await running.catch(() => {})
  const job = (async () => {
    const results = await Promise.allSettled([checkBill(), checkWise()])
    const out: SyncResult = { checked: 0, recorded: [], problems: [], found: [] }
    for (const [i, r] of results.entries()) {
      const who = i === 0 ? 'BILL' : 'Wise'
      if (r.status === 'rejected') {
        out.problems.push(`${who}: ${(r.reason as { statusMessage?: string })?.statusMessage ?? (r.reason as Error)?.message}`)
        continue
      }
      out.checked += r.value.checked
      out.recorded.push(...r.value.recorded)
      out.problems.push(...r.value.problems)
      out.found!.push(...(r.value.found ?? []))
    }
    return out
  })()
  running = job
  try {
    return await job
  }
  finally {
    if (running === job) running = null
  }
}
