/**
 * Marks every Client Hub page tied to a matter Active or Inactive to match the
 * app: Active while the matter is open, Inactive once it is closed. Only that
 * one column is changed on each page.
 */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const db = useDb()
  const notion = await loadNotion(db)
  const { column, wrong } = await activeMismatches(db)
  if (!column) throw createError({ statusCode: 409, statusMessage: 'The Client Hub has no Status column offering Active and Inactive.' })
  const api = notionApi(notion.token!)
  let changed = 0
  const failed: string[] = []
  for (const w of wrong) {
    try {
      await setHubActive(api, notion.settings.clientHubId!, w.pageId, w.want === 'Active')
      changed++
    }
    catch {
      failed.push(w.pageTitle)
    }
  }
  await audit(event, { action: 'notion.status_matched', entity: 'notion', entityId: null, before: wrong.map(w => ({ page: w.pageTitle, status: w.now })), after: { changed, failed } })
  return { changed, failed }
})
