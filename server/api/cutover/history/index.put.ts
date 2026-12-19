import { SaveHistory } from '#shared/historyPl'

/** Saves a year's profit and loss from Clio Accounting, replacing what was saved for that year. Owner only. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'settings')
  if (user.role !== 'owner') throw createError({ statusCode: 403, statusMessage: 'Only the owner can bring in past figures.' })
  const input = await readValidatedBody(event, SaveHistory.parse)
  return await useDb().transaction(async (tx) => {
    const before = (await savedYears(tx)).find(y => y.year === input.year) ?? null
    const after = await saveHistory(tx, input, user.id)
    await audit(event, { action: 'cutover.history_saved', entity: 'settings', entityId: `history_pl:${input.year}`, before, after }, tx)
    return after
  })
})
