import { z } from 'zod'

const Body = z.object({ to: z.string().trim().email('Enter a full email address') })

/** Sends a short message with the saved settings, to prove they work. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { to } = await readValidatedBody(event, Body.parse)
  const db = useDb()
  const send = await mailSender(db)
  const { firm } = await loadInvoiceSettings(db)
  try {
    await send({ to: [to], subject: `Test message from ${firm.name}`, text: `This is a test from JL Practice Manager.\n\nIf you are reading it, invoices and reminders can be emailed from the app.` })
  }
  catch (e) {
    throw createError({ statusCode: 502, statusMessage: mailError(e) })
  }
  await audit(event, { action: 'email.test_sent', entity: 'settings', entityId: 'email', after: { to } })
  return { ok: true }
})
