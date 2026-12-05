import { z } from 'zod'
import { canAccess } from '#shared/roles'

const Query = z.object({ kind: z.enum(['invoice', 'bill', 'cost', 'entry']), id: z.string().uuid() })

/** A read-only look at what a bank line could be matched to or pay, for the window on the Bank tab. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { kind, id } = await getValidatedQuery(event, Query.parse)
  return await bankPreview(useDb(), kind, id, canAccess(user.role, 'billing'))
})
