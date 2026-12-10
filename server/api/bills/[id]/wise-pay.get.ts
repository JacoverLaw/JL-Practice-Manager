import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { bills, contacts } from '../../../db/schema'

const Params = z.object({ id: z.string().uuid() })

/** What paying this bill through Wise would look like: the recipient there and the balance it is paid from. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const c = await loadWise(db)
  if (!c.secrets) return { connected: false as const }
  const [row] = await db.select({ bill: bills, contact: contacts }).from(bills).innerJoin(contacts, eq(contacts.id, bills.vendorId)).where(eq(bills.id, id)).limit(1)
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Bill not found' })
  const base = { connected: true as const, ready: wiseReady(c), environment: c.settings.environment, contact: { id: row.contact.id, name: row.contact.displayName } }
  if (!wiseReady(c)) return { ...base, recipient: null, balanceCents: null }
  const { api, paths } = wiseSession(c)
  const [recipient, balances] = await Promise.all([
    row.contact.wiseRecipientId ? getWiseRecipient(api, paths, row.contact.wiseRecipientId) : Promise.resolve(null),
    wiseBalances(api, paths, c.settings.profileId!)
  ])
  return { ...base, recipient, balanceCents: balances.find(b => b.id === c.settings.balanceId)?.valueCents ?? null }
})
