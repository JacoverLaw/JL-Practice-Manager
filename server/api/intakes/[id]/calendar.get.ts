import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Calendar events that look like this prospect's consult: their email among the guests, or their name in the event. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const { contact, person } = await loadIntake(db, id)
  const terms = [person?.email, contact.email, contact.displayName, person?.displayName].filter((t): t is string => !!t?.trim())
  return { events: await consultEvents(googleApi(db), [...new Set(terms)]) }
})
