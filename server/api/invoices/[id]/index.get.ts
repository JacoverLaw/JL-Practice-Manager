import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const [invoice, confido] = await Promise.all([loadInvoice(db, id), loadConfido(db)])
  return { ...invoice, onlinePaymentsReady: confidoReady(confido) }
})
