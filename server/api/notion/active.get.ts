/** Client Hub pages whose Active / Inactive mark differs from their matter's status in the app. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  return await activeMismatches(useDb())
})
