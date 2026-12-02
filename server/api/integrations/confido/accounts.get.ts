/** The bank accounts linked at Confido, to choose where invoice payments go. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { api } = await savedConfidoApi(useDb())
  return await confidoAccount(api)
})
