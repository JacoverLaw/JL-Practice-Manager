import { asc } from 'drizzle-orm'
import { matterStatuses, tags } from '../../db/schema'

/** Statuses and tags for filters and forms. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const db = useDb()
  const [statuses, tagRows] = await Promise.all([
    db.select().from(matterStatuses).orderBy(asc(matterStatuses.sort)),
    db.select().from(tags).orderBy(asc(tags.name))
  ])
  return { statuses, tags: tagRows }
})
