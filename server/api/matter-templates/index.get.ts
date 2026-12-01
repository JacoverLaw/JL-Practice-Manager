import { asc, sql } from 'drizzle-orm'
import { matterTemplates } from '../../db/schema'

// Columns in the count are spelled out with their table: with a single table in
// the outer query, generated column references are unqualified and would bind
// to the inner table instead.
/** Every package, archived ones included, with how many matters were opened from each. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const rows = await useDb().select({
    template: matterTemplates,
    matterCount: sql<number>`(select count(*)::int from matters m where m.template_id = "matter_templates"."id")`
  }).from(matterTemplates).orderBy(asc(matterTemplates.archived), asc(matterTemplates.name))
  return { rows: rows.map(r => ({ ...r.template, matterCount: r.matterCount })) }
})
