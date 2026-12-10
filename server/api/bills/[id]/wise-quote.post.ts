import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { bills, contacts } from '../../../db/schema'
import { WiseQuoteInput } from '#shared/vendorPayments'

const Params = z.object({ id: z.string().uuid() })

/** Wise's price for paying this bill now: the rate, its fee, and the dollars taken from the balance. Nothing is paid. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, WiseQuoteInput.parse)
  const db = useDb()
  const c = await loadWise(db)
  if (!wiseReady(c)) throw createError({ statusCode: 409, statusMessage: 'Finish setting up Wise under Settings, Integrations first.' })
  const [row] = await db.select({ recipientId: contacts.wiseRecipientId, vendor: contacts.displayName }).from(bills).innerJoin(contacts, eq(contacts.id, bills.vendorId)).where(eq(bills.id, id)).limit(1)
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Bill not found' })
  if (!row.recipientId) throw createError({ statusCode: 409, statusMessage: `Link ${row.vendor} to a recipient at Wise first.` })
  const { api, paths } = wiseSession(c)
  const recipient = await getWiseRecipient(api, paths, row.recipientId)
  return await wiseQuote(api, paths, c.settings.profileId!, recipient, input)
})
