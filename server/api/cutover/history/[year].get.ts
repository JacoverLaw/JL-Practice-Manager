/** One saved year, line by line with its twelve months. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'reports')
  const year = Number(getRouterParam(event, 'year'))
  if (!Number.isInteger(year)) throw createError({ statusCode: 400, statusMessage: 'Not a year.' })
  return { year, lines: await historyYear(useDb(), year) }
})
