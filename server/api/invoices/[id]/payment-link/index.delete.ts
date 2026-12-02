import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Turns off paying this invoice online. The link stops working at Confido. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const { api } = await savedConfidoApi(db)
  const link = await cancelPaymentLink(db, api, id)
  if (!link) throw createError({ statusCode: 404, statusMessage: 'This invoice has no open payment link.' })
  await audit(event, { action: 'invoice.payment_link_removed', entity: 'invoice', entityId: id })
  return link
})
