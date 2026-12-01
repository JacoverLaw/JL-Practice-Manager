import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { timers } from '../../../db/schema'

const Params = z.object({ id: z.string().uuid() })

/** Throws a timer away without logging its time. Audited, since it discards recorded work. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)

  return await useDb().transaction(async (tx) => {
    const [before] = await tx.delete(timers).where(and(eq(timers.id, id), eq(timers.userId, user.id))).returning()
    if (!before) throw createError({ statusCode: 404, statusMessage: 'Timer not found' })
    await audit(event, { action: 'timer.discarded', entity: 'timer', entityId: id, before: { ...before, seconds: timerSeconds(before) } }, tx)
    return { ok: true }
  })
})
