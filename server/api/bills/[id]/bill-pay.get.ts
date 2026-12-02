import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { bills, contacts } from '../../../db/schema'

const Params = z.object({ id: z.string().uuid() })
const Query = z.object({ amountCents: z.coerce.number().int().min(1).optional() })

/** What paying this bill through BILL would look like: the vendor there, when it goes out and arrives, and the fee. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { amountCents } = await getValidatedQuery(event, Query.parse)
  const db = useDb()
  const c = await loadBillCom(db)
  if (!c.secrets) return { connected: false as const }
  const [row] = await db.select({ bill: bills, contact: contacts }).from(bills).innerJoin(contacts, eq(contacts.id, bills.vendorId)).where(eq(bills.id, id)).limit(1)
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Bill not found' })
  const base = { connected: true as const, ready: billComReady(c), trustedUntil: trustedUntil(c), environment: c.settings.environment, contact: { id: row.contact.id, name: row.contact.displayName, email: row.contact.email, address: row.contact.address } }
  if (!row.contact.billVendorId) return { ...base, vendor: null, options: null }
  const { api } = await billComSession(c)
  const vendor = await getBillVendor(api, row.contact.billVendorId)
  const amount = amountCents ?? (row.bill.totalCents - row.bill.paidCents)
  const options = vendor.currency === 'USD' && c.settings.fundingAccountId && amount > 0 ? await billPayOptions(api, vendor.id, amount, c.settings.fundingAccountId).catch(() => null) : null
  return { ...base, vendor, options }
})
