import { and, eq, inArray } from 'drizzle-orm'
import { bills, contacts } from '../../db/schema'
import { WiseQuoteManyInput } from '#shared/vendorPayments'

/** Wise's price for paying several bills of one vendor with one transfer. Nothing is paid. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const input = await readValidatedBody(event, WiseQuoteManyInput.parse)
  const db = useDb()
  const c = await loadWise(db)
  if (!wiseReady(c)) throw createError({ statusCode: 409, statusMessage: 'Finish setting up Wise under Settings, Integrations first.' })
  const rows = await db.selectDistinct({ recipientId: contacts.wiseRecipientId, vendor: contacts.displayName, vendorId: contacts.id })
    .from(bills).innerJoin(contacts, eq(contacts.id, bills.vendorId)).where(and(inArray(bills.id, input.billIds)))
  if (rows.length !== 1) throw createError({ statusCode: 400, statusMessage: 'One Wise transfer goes to one vendor. Choose expenses from the same vendor.' })
  const row = rows[0]!
  if (!row.recipientId) throw createError({ statusCode: 409, statusMessage: `Link ${row.vendor} to a recipient at Wise first.` })
  const { api, paths } = wiseSession(c)
  const recipient = await getWiseRecipient(api, paths, row.recipientId)
  return await wiseQuote(api, paths, c.settings.profileId!, recipient, { amountCents: input.amountCents, targetAmount: input.targetAmount })
})
