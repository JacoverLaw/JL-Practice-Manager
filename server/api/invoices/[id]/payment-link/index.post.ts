import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Makes the page where the client pays this invoice online, or brings its amount up to date. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const { api, settings } = await savedConfidoApi(db)
  const link = await ensurePaymentLink(db, api, settings, id, user.id)
  await audit(event, { action: 'invoice.payment_link', entity: 'invoice', entityId: id, after: { url: link.url, amountCents: link.amountCents } })
  return link
})
