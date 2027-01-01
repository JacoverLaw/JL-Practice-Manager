import { z } from 'zod'
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm'
import { contacts, matters, matterStatuses, matterTags, tags } from '../../db/schema'

const Query = z.object({
  q: z.string().trim().max(200).optional(),
  statusId: z.string().uuid().optional(),
  tagId: z.string().uuid().optional(),
  clientId: z.string().uuid().optional(),
  /** open: only matters whose status is not a closed one. */
  scope: z.enum(['open', 'closed', 'all']).default('open'),
  limit: z.coerce.number().int().min(1).max(2000).default(500)
})

export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const q = await getValidatedQuery(event, Query.parse)
  const like = q.q ? `%${q.q.replace(/[\\%_]/g, m => `\\${m}`)}%` : null

  const rows = await useDb().select({
    id: matters.id,
    number: matters.number,
    title: matters.title,
    clientId: matters.clientId,
    clientName: contacts.displayName,
    status: matterStatuses.name,
    statusColor: matterStatuses.color,
    statusClosed: matterStatuses.isClosed,
    practiceArea: matters.practiceArea,
    billingMode: matters.billingMode,
    rateCents: effectiveRateSql,
    rateFrom: rateSourceSql,
    openedOn: matters.openedOn,
    tags: sql<{ id: string, name: string, color: string }[]>`coalesce((
      select json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color) order by t.name)
      from ${matterTags} mt join ${tags} t on t.id = mt.tag_id
      where mt.matter_id = ${matters.id}), '[]'::json)`
  }).from(matters)
    .innerJoin(contacts, eq(contacts.id, matters.clientId))
    .innerJoin(matterStatuses, eq(matterStatuses.id, matters.statusId))
    .where(and(
      q.scope === 'all' ? undefined : eq(matterStatuses.isClosed, q.scope === 'closed'),
      q.statusId ? eq(matters.statusId, q.statusId) : undefined,
      q.clientId ? eq(matters.clientId, q.clientId) : undefined,
      q.tagId ? sql`exists (select 1 from ${matterTags} mt where mt.matter_id = ${matters.id} and mt.tag_id = ${q.tagId})` : undefined,
      like ? or(ilike(matters.title, like), ilike(matters.number, like), ilike(contacts.displayName, like)) : undefined
    ))
    .orderBy(desc(matters.openedOn), desc(matters.number))
    .limit(q.limit)
  return { rows }
})
