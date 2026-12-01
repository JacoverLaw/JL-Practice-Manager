export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const logo = await loadLogo(useDb())
  if (!logo) throw createError({ statusCode: 404, statusMessage: 'No logo' })
  setResponseHeaders(event, { 'content-type': logo.mime, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  return logo.data
})
