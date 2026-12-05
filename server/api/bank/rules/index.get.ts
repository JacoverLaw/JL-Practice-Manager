/** Every saved bank rule, with how many lines waiting for review each one is suggesting for. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  return await listRules(useDb())
})
