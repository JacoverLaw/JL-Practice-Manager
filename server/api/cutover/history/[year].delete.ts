/** Removes a saved year of past figures. Owner only. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'settings')
  if (user.role !== 'owner') throw createError({ statusCode: 403, statusMessage: 'Only the owner can remove past figures.' })
  const year = Number(getRouterParam(event, 'year'))
  if (!Number.isInteger(year)) throw createError({ statusCode: 400, statusMessage: 'Not a year.' })
  return await useDb().transaction(async (tx) => {
    const before = (await savedYears(tx)).find(y => y.year === year) ?? null
    await deleteHistory(tx, year)
    if (before) await audit(event, { action: 'cutover.history_removed', entity: 'settings', entityId: `history_pl:${year}`, before, after: null }, tx)
    return { ok: true }
  })
})
