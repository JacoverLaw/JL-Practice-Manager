import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { users } from '../../db/schema'

const Body = z.object({
  current: z.string().min(1),
  next: z.string().min(12, 'Use at least 12 characters').max(200)
})

export default defineEventHandler(async (event) => {
  const { user } = await requireUserSession(event)
  const body = await readValidatedBody(event, Body.parse)

  if (tooManyAttempts(`password:${user.id}`)) {
    throw createError({ statusCode: 429, statusMessage: 'Too many attempts. Try again in 15 minutes.' })
  }
  const db = useDb()
  const [row] = await db.select().from(users).where(eq(users.id, user.id)).limit(1)
  if (!row || !await verifyPassword(row.passwordHash, body.current)) {
    await audit(event, { action: 'auth.password_change_failed', entity: 'user', entityId: user.id })
    throw createError({ statusCode: 400, statusMessage: 'Your current password is not correct' })
  }
  if (body.next === body.current) {
    throw createError({ statusCode: 400, statusMessage: 'Choose a password different from the current one' })
  }

  await db.update(users).set({ passwordHash: await hashPassword(body.next) }).where(eq(users.id, user.id))
  clearAttempts(`password:${user.id}`)
  await audit(event, { action: 'auth.password_changed', entity: 'user', entityId: user.id })
  return { ok: true }
})
