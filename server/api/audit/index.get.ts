import { z } from 'zod'
import { desc, lt } from 'drizzle-orm'
import { auditLog } from '../../db/schema'

const Query = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50)
})

export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const q = await getValidatedQuery(event, Query.parse)
  const rows = await useDb().select().from(auditLog)
    .where(q.before ? lt(auditLog.id, q.before) : undefined)
    .orderBy(desc(auditLog.id))
    .limit(q.limit)
  return { rows, nextBefore: rows.length === q.limit ? rows.at(-1)!.id : null }
})
