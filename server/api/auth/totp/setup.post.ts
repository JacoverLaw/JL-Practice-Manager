import QRCode from 'qrcode'
import { eq } from 'drizzle-orm'
import { users } from '../../../db/schema'

/** Starts enrolment: stores a new secret (not yet active) and returns its QR code. */
export default defineEventHandler(async (event) => {
  const { user } = await requireUserSession(event)
  if (user.totpEnabled) {
    throw createError({ statusCode: 409, statusMessage: 'Two-step sign-in is already on' })
  }
  const secret = newTotpSecret()
  await useDb().update(users).set({ totpSecretEnc: encryptSecret(secret) }).where(eq(users.id, user.id))
  const uri = totpFor(secret, user.email).toString()
  await audit(event, { action: 'auth.totp_setup_started', entity: 'user', entityId: user.id })
  return { secret, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) }
})
