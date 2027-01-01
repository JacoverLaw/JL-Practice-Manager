import { z } from 'zod'

const Body = z.object({ matterIds: z.array(z.string().uuid()).min(1).max(5000) })

/** Takes the rate off each matter, so it follows its client's rate or the standard one. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { matterIds } = await readValidatedBody(event, Body.parse)
  return await useDb().transaction(async (tx) => {
    const changed = await clearMatterRates(tx, matterIds)
    for (const c of changed) {
      await audit(event, { action: 'matter.updated', entity: 'matter', entityId: c.after.id, before: c.before, after: c.after }, tx)
    }
    return { changed: changed.length }
  })
})
