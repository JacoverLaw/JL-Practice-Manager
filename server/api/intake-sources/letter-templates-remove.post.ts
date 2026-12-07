import { z } from 'zod'

const Body = z.object({ id: z.string().max(200) })

/** Takes a template off the list. The Google Doc itself is left in Drive. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await readValidatedBody(event, Body.parse)
  const db = useDb()
  const s = await loadLetterSettings(db)
  await saveLetterSettings(db, { ...s, templates: s.templates.filter(t => t.id !== id) })
  return { ok: true }
})
