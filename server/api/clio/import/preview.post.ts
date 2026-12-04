/** Reads everything from Clio and reports what an import would do. Saves nothing. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  await mustAllowClioImport(useDb())
  const plan = await planImport(useDb(), await readClio())
  return plan.summary
})
