import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { timeEntries, timers } from '../../../db/schema'
import { billableMinutes } from '#shared/time'

const Params = z.object({ id: z.string().uuid() })
const Body = z.object({
  matterId: z.string().uuid('Choose a matter'),
  workedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  description: z.string().trim().max(5000).default(''),
  billable: z.boolean().default(true),
  /** Left out: the timer's time, rounded up to the billing increment. */
  minutes: z.number().int().min(1).max(1440).optional()
})

/** Turns a timer into a time entry and removes the timer, as one step. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const body = await readValidatedBody(event, Body.parse)
  const db = useDb()
  const matter = await requireMatter(db, body.matterId)

  return await db.transaction(async (tx) => {
    const [timer] = await tx.delete(timers).where(and(eq(timers.id, id), eq(timers.userId, user.id))).returning()
    if (!timer) throw createError({ statusCode: 404, statusMessage: 'Timer not found' })

    const seconds = timerSeconds(timer)
    const [entry] = await tx.insert(timeEntries).values({
      matterId: body.matterId,
      userId: user.id,
      workedOn: body.workedOn,
      minutes: Math.min(1440, body.minutes ?? billableMinutes(seconds)),
      description: body.description,
      billable: body.billable,
      rateCents: await defaultRateCents(tx, matter)
    }).returning()
    await audit(event, { action: 'time_entry.created', entity: 'time_entry', entityId: entry!.id, after: { ...entry, fromTimerSeconds: seconds } }, tx)
    return entry!
  })
})
