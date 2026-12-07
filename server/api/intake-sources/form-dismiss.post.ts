import { z } from 'zod'

const Body = z.object({ responseId: z.string().regex(/^[A-Za-z0-9_-]{6,200}$/), undo: z.boolean().default(false) })

/** Hides a form response that is not a real prospect (spam, a test), or brings it back. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { responseId, undo } = await readValidatedBody(event, Body.parse)
  const db = useDb()
  const form = await loadIntakeForm(db)
  if (!form) throw createError({ statusCode: 409, statusMessage: 'No intake form is connected.' })
  const dismissed = undo ? form.dismissed.filter(d => d !== responseId) : [...new Set([...form.dismissed, responseId])].slice(-2000)
  await saveIntakeForm(db, { ...form, dismissed })
  return { ok: true }
})
