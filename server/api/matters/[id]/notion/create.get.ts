import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })
const Query = z.object({ name: z.string().trim().max(200).optional() })

/** What making this matter's Notion page and tag would do. Reads Notion; changes nothing. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { name } = await getValidatedQuery(event, Query.parse)
  return planMatterNotion(useDb(), id, { name })
})
