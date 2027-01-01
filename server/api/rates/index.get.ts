import { z } from 'zod'

const Query = z.object({ clientId: z.string().uuid().optional() })

/** The standard rate, and the rate a client's matters follow when they have none of their own. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { clientId } = await getValidatedQuery(event, Query.parse)
  const db = useDb()
  return { standardCents: await standardRateCents(db), followed: await followedRate(db, clientId ?? null) }
})
