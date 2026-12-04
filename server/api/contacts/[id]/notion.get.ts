import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { matters } from '../../../db/schema'

const Params = z.object({ id: z.string().uuid() })

/** Open tasks and notes for each of a client's matters, read from Notion. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const own = await db.select({ id: matters.id }).from(matters).where(eq(matters.clientId, id)).limit(60)
  return { matters: await matterNotion(db, own.map(m => m.id), { fresh: getQuery(event).fresh === '1' }) }
})
