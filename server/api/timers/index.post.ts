import { z } from 'zod'
import { sql } from 'drizzle-orm'
import { timers } from '../../db/schema'

const Body = z.object({
  matterId: z.string().uuid().nullable().optional(),
  description: z.string().trim().max(5000).default(''),
  start: z.boolean().default(true)
})

/** Adds a timer. Started by default, which pauses whichever timer was running. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const body = await readValidatedBody(event, Body.parse)
  const db = useDb()
  if (body.matterId) await requireMatter(db, body.matterId)

  return await db.transaction(async (tx) => {
    if (body.start) await pauseRunningTimers(tx, user.id)
    const [row] = await tx.insert(timers).values({
      userId: user.id,
      matterId: body.matterId ?? null,
      description: body.description,
      startedAt: body.start ? sql`now()` : null
    }).returning()
    return row!
  })
})
