/** The years of profit and loss saved from Clio Accounting. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  return await savedYears(useDb())
})
