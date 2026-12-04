import { asc, eq, inArray } from 'drizzle-orm'
import { contacts, matters } from '../db/schema'
import type { HubPage, MatterNotion, NotionTask } from '#shared/notion'
import { hubPages, loadNotion, notionApi, openTasks, pageNotes, tasksTagged, type NotionApi } from './notion'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

const say = (e: any) => String(e?.statusMessage || e?.message || 'Notion could not be read')

/**
 * What Notion holds for each of the given matters: open tasks carrying the
 * matter's tag and the notes on its Client Hub page. A problem reading Notion
 * comes back as words, never as a failed page, so the rest of the matter
 * still shows.
 */
export async function matterNotion(db: Db | Tx, matterIds: string[], opts: { fresh?: boolean, api?: NotionApi } = {}): Promise<MatterNotion[]> {
  if (!matterIds.length) return []
  const rows = await db.select({
    id: matters.id, title: matters.title, clientName: contacts.displayName,
    notionName: matters.notionName, notionPageId: matters.notionPageId, notionTag: matters.notionTag
  }).from(matters).innerJoin(contacts, eq(contacts.id, matters.clientId))
    .where(inArray(matters.id, matterIds)).orderBy(asc(matters.openedOn), asc(matters.number))
  const notion = await loadNotion(db)
  const readAt = new Date().toISOString()
  const base = (m: typeof rows[number]): MatterNotion => ({
    state: 'not-connected', matterId: m.id, matterTitle: m.title, notionName: m.notionName, tag: m.notionTag ?? m.notionName,
    pageUrl: null, tasks: [], notes: [], problem: null, readAt
  })
  if (!notion.token) return rows.map(base)
  const api = opts.api ?? notionApi(notion.token)
  const fresh = !!opts.fresh

  let tasks: NotionTask[] = []
  let pages: HubPage[] = []
  let shared: string | null = null
  const linked = rows.filter(m => m.notionPageId || m.notionTag || m.notionName)
  if (linked.length) {
    const [t, p] = await Promise.allSettled([
      notion.settings.tasksId ? openTasks(api, notion.settings.tasksId, fresh) : Promise.resolve([]),
      notion.settings.clientHubId && linked.some(m => m.notionPageId) ? hubPages(api, notion.settings.clientHubId, fresh) : Promise.resolve([])
    ])
    if (t.status === 'fulfilled') tasks = t.value
    else shared = say(t.reason)
    if (p.status === 'fulfilled') pages = p.value
    else shared ??= say(p.reason)
  }

  const out: MatterNotion[] = []
  // One matter at a time: Notion allows only a few calls a second.
  for (const m of rows) {
    const view = base(m)
    if (!m.notionPageId && !m.notionTag && !m.notionName) {
      out.push({ ...view, state: 'not-linked' })
      continue
    }
    view.state = 'ok'
    view.problem = shared
    view.tasks = tasksTagged(tasks, view.tag)
    if (m.notionPageId) {
      view.pageUrl = pages.find(p => p.id === m.notionPageId)?.url || `https://www.notion.so/${m.notionPageId.replace(/-/g, '')}`
      try {
        view.notes = await pageNotes(api, m.notionPageId, fresh, [notion.settings.tasksId, notion.settings.clientHubId])
      }
      catch (e) {
        view.problem ??= say(e)
      }
    }
    out.push(view)
  }
  return out
}
