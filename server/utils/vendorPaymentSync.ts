import { and, inArray, sql } from 'drizzle-orm'
import { vendorPaymentOrders } from '../db/schema'
import { billComSession, loadBillCom, syncVendorPayments } from './billcom'

let running: Promise<unknown> | null = null

/** One check of BILL at a time, whether started by the timer or from the screen. Skipped when nothing is on its way. */
export async function runVendorPaymentSync() {
  if (running) await running.catch(() => {})
  const db = useDb()
  const c = await loadBillCom(db)
  if (!c.secrets) return { checked: 0, recorded: [] as string[], problems: [] as string[], skipped: 'BILL is not connected.' }
  const [any_] = await db.select({ id: vendorPaymentOrders.id }).from(vendorPaymentOrders)
    .where(and(inArray(vendorPaymentOrders.status, ['scheduled', 'processing', 'paid']), sql`coalesce(${vendorPaymentOrders.providerStatus}, '') not in ('CLEARED', 'DELIVERED')`)).limit(1)
  if (!any_) return { checked: 0, recorded: [] as string[], problems: [] as string[] }
  const job = (async () => {
    const { api } = await billComSession(c)
    return await syncVendorPayments(db, api, c.settings)
  })()
  running = job
  try {
    return await job
  }
  finally {
    if (running === job) running = null
  }
}
