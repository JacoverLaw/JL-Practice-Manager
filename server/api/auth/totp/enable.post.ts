import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { users } from '../../../db/schema'

const Body = z.object({ code: z.string().min(6) })

/** Finishes enrolment once the user proves their authenticator works. */
export default defineEventHandler(async (event) => {
  const { user } = await requireUserSession(event)
  const { code } = await readValidatedBody(event, Body.parse)
  const db = useDb()
  const [row] = await db.select().from(users).where(eq(users.id, user.id)).limit(1)
  if (!row?.totpSecretEnc || !verifyTotp(decryptSecret(row.totpSecretEnc), code)) {
    throw createError({ statusCode: 400, statusMessage: 'That code did not match. Try the next one.' })
  }
  await db.update(users).set({ totpEnabled: true }).where(eq(users.id, user.id))
  await setUserSession(event, { user: { ...user, totpEnabled: true } })
  await audit(event, { action: 'auth.totp_enabled', entity: 'user', entityId: user.id })
  return { ok: true }
})
