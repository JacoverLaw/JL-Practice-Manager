/** Reads everything from Clio and compares its totals with what is stored here. Changes nothing. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  return await checkAgainstClio(useDb(), await readClio())
})
