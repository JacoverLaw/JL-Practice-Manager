/** Whether the Scan button can be offered on an expense. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  return { ready: !!(await loadScanner(useDb())).apiKey }
})
