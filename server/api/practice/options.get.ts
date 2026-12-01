import { asc, eq } from 'drizzle-orm'
import { matterStatuses, matterTemplates, tags } from '../../db/schema'

/** Statuses, tags and package templates for filters and forms. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const db = useDb()
  const [statuses, tagRows, templates] = await Promise.all([
    db.select().from(matterStatuses).orderBy(asc(matterStatuses.sort)),
    db.select().from(tags).orderBy(asc(tags.name)),
    db.select().from(matterTemplates).where(eq(matterTemplates.archived, false)).orderBy(asc(matterTemplates.name))
  ])
  return { statuses, tags: tagRows, templates }
})
