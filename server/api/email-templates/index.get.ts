export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  return await listTemplates(useDb())
})
