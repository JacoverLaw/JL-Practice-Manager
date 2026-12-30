/** Costs copied from Clio that could still be owed to a vendor, for the owner to pick from. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  return { rows: await clioCostsToBill(useDb()) }
})
