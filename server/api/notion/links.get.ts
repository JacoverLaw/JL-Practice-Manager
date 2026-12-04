import { asc, eq } from 'drizzle-orm'
import { contacts, matterStatuses, matters } from '../../db/schema'
import { suggestLinks, type HubPage } from '#shared/notion'

/**
 * Every matter with its Notion name, page and tag, the Client Hub pages and
 * task tags to choose from, and a proposal for each matter still missing one.
 */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const db = useDb()
  const rows = await db.select({
    id: matters.id, number: matters.number, title: matters.title, clientId: matters.clientId, clientName: contacts.displayName,
    clioId: matters.clioId, closed: matterStatuses.isClosed,
    notionName: matters.notionName, notionPageId: matters.notionPageId, notionTag: matters.notionTag
  }).from(matters).innerJoin(contacts, eq(contacts.id, matters.clientId)).innerJoin(matterStatuses, eq(matterStatuses.id, matters.statusId))
    .orderBy(asc(contacts.displayName), asc(matters.openedOn), asc(matters.number))

  const n = await loadNotion(db)
  let pages: HubPage[] = []
  let tags: string[] = []
  let problem: string | null = null
  if (n.token) {
    const api = notionApi(n.token)
    const fresh = getQuery(event).fresh === '1'
    try {
      if (n.settings.clientHubId) pages = await hubPages(api, n.settings.clientHubId, fresh)
      if (n.settings.tasksId) tags = await taskTags(api, n.settings.tasksId, fresh)
    }
    catch (e: any) {
      problem = String(e?.statusMessage || 'Notion could not be read')
    }
  }
  return { connected: !!n.token, ready: notionReady(n), problem, matters: rows, pages, tags, suggestions: suggestLinks(rows, pages, tags) }
})
