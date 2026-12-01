import { z } from 'zod'
import { and, desc, eq, ne } from 'drizzle-orm'
import { matterStatuses, matters } from '../../../db/schema'

const Params = z.object({ id: z.string().uuid() })

/** The figures and the short lists on a matter's overview. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const money = await matterMoney(db, id, firmToday())
  if (!money) throw createError({ statusCode: 404, statusMessage: 'Matter not found' })

  const [self] = await db.select({ clientId: matters.clientId }).from(matters).where(eq(matters.id, id)).limit(1)
  const otherMatters = await db.select({
    id: matters.id, number: matters.number, title: matters.title, openedOn: matters.openedOn,
    statusName: matterStatuses.name, statusColor: matterStatuses.color, closed: matterStatuses.isClosed
  }).from(matters).innerJoin(matterStatuses, eq(matterStatuses.id, matters.statusId))
    .where(and(eq(matters.clientId, self!.clientId), ne(matters.id, id)))
    .orderBy(matterStatuses.isClosed, desc(matters.openedOn)).limit(50)

  return { money, otherMatters }
})
