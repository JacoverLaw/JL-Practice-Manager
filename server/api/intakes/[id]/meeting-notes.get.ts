import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Notion AI meeting notes to read for this prospect: those naming them first, then recent ones. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const { contact, person } = await loadIntake(db, id)
  const notion = await loadNotion(db)
  if (!notion.token) return { connected: false, notes: [] }
  const terms = [contact.displayName, person?.displayName, contact.type === 'person' ? contact.lastName : null].filter((t): t is string => !!t?.trim())
  return { connected: true, notes: await findMeetingNotes(notionApi(notion.token), terms) }
})
