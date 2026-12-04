/** Where each step of the move off Clio stands. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  return await cutoverStatus(useDb())
})
