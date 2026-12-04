/** What "Start fresh" would delete and carry over. Changes nothing. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'settings')
  if (user.role !== 'owner') throw createError({ statusCode: 403, statusMessage: 'Only the owner can start fresh.' })
  return await resetPreview(useDb())
})
