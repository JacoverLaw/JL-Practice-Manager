import { z } from 'zod'
import { and, eq, sql } from 'drizzle-orm'
import { timers } from '../../../db/schema'

const Params = z.object({ id: z.string().uuid() })
const Body = z.object({
  action: z.enum(['start', 'pause']).optional(),
  matterId: z.string().uuid().nullable().optional(),
  description: z.string().trim().max(5000).optional(),
  /** Sets the time on the clock. A running timer carries on from here. */
  seconds: z.number().int().min(0).max(86400).optional()
})

/** Starts or pauses a timer, or changes what it is for. Starting one pauses the rest. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const body = await readValidatedBody(event, Body.parse)
  const db = useDb()
  if (body.matterId) await requireMatter(db, body.matterId)

  return await db.transaction(async (tx) => {
    const mine = and(eq(timers.id, id), eq(timers.userId, user.id))
    const [timer] = await tx.select().from(timers).where(mine).for('update').limit(1)
    if (!timer) throw createError({ statusCode: 404, statusMessage: 'Timer not found' })

    if (body.action === 'start' && !timer.startedAt) {
      await pauseRunningTimers(tx, user.id)
      await tx.update(timers).set({ startedAt: sql`now()` }).where(mine)
    }
    if (body.action === 'pause' && timer.startedAt) {
      await pauseRunningTimers(tx, user.id, id)
    }
    const set: Partial<typeof timers.$inferInsert> = {}
    if (body.matterId !== undefined) set.matterId = body.matterId
    if (body.description !== undefined) set.description = body.description
    if (body.seconds !== undefined) {
      set.accumulatedSeconds = body.seconds
      const [now] = await tx.select({ startedAt: timers.startedAt }).from(timers).where(mine).limit(1)
      if (now?.startedAt) set.startedAt = sql`now()` as unknown as Date
    }
    if (Object.keys(set).length) await tx.update(timers).set(set).where(mine)

    const [after] = await tx.select().from(timers).where(mine).limit(1)
    return after!
  })
})
