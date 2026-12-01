export default defineEventHandler(async (event) => {
  await requireArea(event, 'trust')
  return { rows: await listReconciliations(useDb()) }
})
