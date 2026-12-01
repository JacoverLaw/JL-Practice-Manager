import { z } from 'zod'

const Body = z.object({ through: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable() })

/** Closes the books through a date, or reopens them. Only the owner may. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  if (user.role !== 'owner') throw createError({ statusCode: 403, statusMessage: 'Only the owner can close or reopen the books.' })
  const { through } = await readValidatedBody(event, Body.parse)
  if (through && through > firmToday()) throw createError({ statusCode: 400, statusMessage: 'The books cannot be closed through a future date.' })
  return await useDb().transaction(async (tx) => {
    const before = await lockedThrough(tx)
    await putSetting(tx, 'books', { lockedThrough: through })
    await audit(event, { action: through ? 'books.closed' : 'books.reopened', entity: 'books', before: { lockedThrough: before }, after: { lockedThrough: through } }, tx)
    return { lockedThrough: through }
  })
})
