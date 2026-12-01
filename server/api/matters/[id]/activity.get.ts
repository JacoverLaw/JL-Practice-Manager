import { z } from 'zod'
import { ACTIVITY_KINDS } from '#shared/practice'

const Params = z.object({ id: z.string().uuid() })
const kind = z.enum(ACTIVITY_KINDS.map(k => k.value) as [string, ...string[]])
const Query = z.object({
  /** Comma-separated kinds; all when left out. */
  kinds: z.string().optional().transform(v => v ? v.split(',').filter(Boolean) : []).pipe(z.array(kind).max(20)),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100000).default(0)
})

/** A matter's timeline, newest first. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const q = await getValidatedQuery(event, Query.parse)
  const db = useDb()
  await requireMatter(db, id)
  return await matterActivity(db, id, { kinds: q.kinds as any, limit: q.limit, offset: q.offset })
})
