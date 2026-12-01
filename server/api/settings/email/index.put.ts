import { z } from 'zod'
import { EmailSettings } from '#shared/invoiceSettings'

const Body = z.object({
  settings: EmailSettings,
  /** Left out to keep the stored password; an empty string removes it. */
  password: z.string().max(500).optional()
})

export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const body = await readValidatedBody(event, Body.parse)
  const db = useDb()
  await db.transaction(async (tx) => {
    const before = await getSetting(tx, 'email')
    await putSetting(tx, 'email', body.settings)
    if (body.password !== undefined) await saveSmtpPassword(tx, body.password || null)
    // The audit entry says the password changed, never what it is.
    await audit(event, { action: 'settings.email_saved', entity: 'settings', entityId: 'email', before, after: { ...body.settings, passwordChanged: body.password !== undefined } }, tx)
  })
  return { ok: true }
})
