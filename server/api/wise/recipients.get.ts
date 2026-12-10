import { z } from 'zod'

const Query = z.object({ q: z.string().max(100).default('') })

/** Recipients saved at Wise, closest to the name first, to link a vendor to one. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { q } = await getValidatedQuery(event, Query.parse)
  const c = await loadWise(useDb())
  if (!c.settings.profileId) throw createError({ statusCode: 409, statusMessage: 'Finish setting up Wise under Settings, Integrations first.' })
  const { api, paths } = wiseSession(c)
  return { recipients: await findWiseRecipients(api, paths, c.settings.profileId, q) }
})
