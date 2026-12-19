/** Whether questions can be asked: the Anthropic key is shared with receipt scanning. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'reports')
  const { apiKey } = await loadScanner(useDb())
  return { ready: !!apiKey, canSetUp: user.role === 'owner' }
})
