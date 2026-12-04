/** The Notion databases shared with the app, for choosing the Client Hub and the task list. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const n = await loadNotion(useDb())
  if (!n.token) throw createError({ statusCode: 409, statusMessage: 'Notion is not connected yet.' })
  return { sources: await listSources(notionApi(n.token)) }
})
