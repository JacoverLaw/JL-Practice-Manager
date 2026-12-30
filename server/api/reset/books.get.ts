/** What clearing the 2026 books would delete. Changes nothing. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'settings')
  if (user.role !== 'owner') throw createError({ statusCode: 403, statusMessage: 'Only the owner can clear the 2026 books.' })
  return await booksResetPreview(useDb())
})
