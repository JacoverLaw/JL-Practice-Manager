import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { users } from '../../db/schema'

const Body = z.object({
  email: z.string().email().transform(s => s.toLowerCase().trim()),
  password: z.string().min(1),
  code: z.string().optional()
})

export default defineEventHandler(async (event) => {
  const body = await readValidatedBody(event, Body.parse)
  const ip = getRequestIP(event, { xForwardedFor: true }) ?? 'unknown'
  const limitKey = `${ip}:${body.email}`

  if (tooManyAttempts(limitKey)) {
    throw createError({ statusCode: 429, statusMessage: 'Too many attempts. Try again in 15 minutes.' })
  }

  const db = useDb()
  const [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1)
  const passwordOk = !!user && !user.disabled && await verifyPassword(user.passwordHash, body.password)

  if (!user || !passwordOk) {
    await audit(event, { action: 'auth.login_failed', entity: 'user', entityId: user?.id, actor: body.email, userId: user?.id })
    throw createError({ statusCode: 401, statusMessage: 'Incorrect email or password' })
  }

  if (user.totpEnabled) {
    if (!body.code) {
      // Password was right; the client now asks for the authenticator code.
      return { totpRequired: true as const }
    }
    if (!user.totpSecretEnc || !verifyTotp(decryptSecret(user.totpSecretEnc), body.code)) {
      await audit(event, { action: 'auth.totp_failed', entity: 'user', entityId: user.id, actor: user.email, userId: user.id })
      throw createError({ statusCode: 401, statusMessage: 'Incorrect authenticator code' })
    }
  }

  clearAttempts(limitKey)
  await setUserSession(event, {
    user: { id: user.id, email: user.email, name: user.name, role: user.role, totpEnabled: user.totpEnabled }
  })
  await audit(event, { action: 'auth.login', entity: 'user', entityId: user.id })
  return { totpRequired: false as const }
})
