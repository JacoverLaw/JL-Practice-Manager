import { and, inArray, sql } from 'drizzle-orm'
import { vendorPaymentOrders } from '../db/schema'
import { bills } from '../db/schema'
import { billComSession, discoverBillPayments, loadBillCom, syncVendorPayments } from './billcom'

let running: Promise<unknown> | null = null

/**
 * One check of BILL at a time, whether started by the timer or from the screen:
 * first for payments scheduled in BILL for bills added there from here, then
 * on every payment on its way. Skipped when there is nothing to ask about.
 */
export async function runVendorPaymentSync() {
  if (running) await running.catch(() => {})
  const db = useDb()
  const c = await loadBillCom(db)
  if (!c.secrets) return { checked: 0, recorded: [] as string[], problems: [] as string[], skipped: 'BILL is not connected.' }
  const [any_] = await db.select({ id: vendorPaymentOrders.id }).from(vendorPaymentOrders)
    .where(and(inArray(vendorPaymentOrders.status, ['scheduled', 'processing', 'paid']), sql`coalesce(${vendorPaymentOrders.providerStatus}, '') not in ('CLEARED', 'DELIVERED')`)).limit(1)
  const [atBill] = await db.select({ id: bills.id }).from(bills).where(and(sql`${bills.status} = 'open'`, sql`${bills.billExternalId} is not null`)).limit(1)
  if (!any_ && !atBill) return { checked: 0, recorded: [] as string[], problems: [] as string[] }
  const job = (async () => {
    const { api } = await billComSession(c)
    const found = atBill ? await discoverBillPayments(db, api) : { found: [], problems: [] }
    const r = await syncVendorPayments(db, api, c.settings)
    return { ...r, found: found.found, problems: [...found.problems, ...r.problems] }
  })()
  running = job
  try {
    return await job
  }
  finally {
    if (running === job) running = null
  }
}
