import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** The matter's open tasks and notes, read from Notion. `?fresh=1` skips the short memory. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  await requireMatter(db, id)
  const [view] = await matterNotion(db, [id], { fresh: getQuery(event).fresh === '1' })
  return view!
})
