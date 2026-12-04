import { asc, eq } from 'drizzle-orm'
import { contacts, matterStatuses, matters } from '../db/schema'
import { notionKey, suggestLinks, type NotionCreate, type NotionCreatePlan } from '#shared/notion'
import { addTasksView, createHubPage, ensureTaskTag, hubHasActive, hubPages, loadNotion, notionApi, notionReady, setHubActive, taskTags, type NotionApi } from './notion'
import { ledgerFail as fail } from './ledger'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

async function everyMatter(db: Db | Tx) {
  return db.select({
    id: matters.id, number: matters.number, title: matters.title, clientId: matters.clientId, clientName: contacts.displayName,
    clioId: matters.clioId, notionName: matters.notionName, notionPageId: matters.notionPageId, notionTag: matters.notionTag
  }).from(matters).innerJoin(contacts, eq(contacts.id, matters.clientId)).orderBy(asc(contacts.displayName), asc(matters.openedOn), asc(matters.number))
}

/**
 * What giving a matter its Notion page and tag would do, without doing it:
 * the name it would go by, and for the page and the tag whether one is
 * already there to be used or a new one would be made.
 */
export async function planMatterNotion(db: Db | Tx, matterId: string, opts: { name?: string | null, api?: NotionApi } = {}): Promise<NotionCreatePlan> {
  const all = await everyMatter(db)
  const m = all.find(x => x.id === matterId)
  if (!m) throw fail(404, 'That matter no longer exists.')
  const notion = await loadNotion(db)
  if (!notion.token || !notionReady(notion)) throw fail(409, 'Notion is not set up yet. Connect it under Settings, Integrations.')
  const api = opts.api ?? notionApi(notion.token)
  const [pages, tags] = [await hubPages(api, notion.settings.clientHubId!, true), await taskTags(api, notion.settings.tasksId!, true)]
  // The proposal looks at the client's other matters: an only or general matter goes by the plain client name.
  const proposed = suggestLinks(all.map(x => x.id === m.id ? { ...x, notionName: null, notionPageId: null, notionTag: null } : x), [], []).find(s => s.matterId === m.id)!.notionName
  const name = (opts.name?.trim() || m.notionName || proposed).trim()

  const tagNow = m.notionTag ?? m.notionName
  const tagHit = tags.find(t => notionKey(t) === notionKey(tagNow ?? name)) ?? null
  const plan: NotionCreatePlan = {
    matterId: m.id, name,
    page: { action: 'create', title: name, id: null, problem: null },
    tag: tagHit ? { action: 'keep', name: tagHit } : { action: 'create', name: tagNow ?? name }
  }
  if (m.notionPageId) {
    plan.page = { action: 'keep', title: pages.find(p => p.id === m.notionPageId)?.title ?? m.notionName ?? name, id: m.notionPageId, problem: null }
  }
  else {
    const same = pages.filter(p => notionKey(p.title) === notionKey(name))
    const holder = same.length ? all.find(x => x.id !== m.id && same.some(p => p.id === x.notionPageId)) : undefined
    const free = same.find(p => !all.some(x => x.notionPageId === p.id))
    if (free) plan.page = { action: 'link', title: free.title, id: free.id, problem: null }
    else if (holder) plan.page = { action: 'create', title: name, id: null, problem: `A Client Hub page named "${name}" already belongs to matter #${holder.number}. Choose another name.` }
  }
  return plan
}

async function matterClosed(db: Db | Tx, matterId: string) {
  const [row] = await db.select({ closed: matterStatuses.isClosed }).from(matters).innerJoin(matterStatuses, eq(matterStatuses.id, matters.statusId)).where(eq(matters.id, matterId))
  return !!row?.closed
}

/**
 * After a matter's status changes in the app: marks its Client Hub page
 * Active, or Inactive once the matter is closed. Does nothing without a page
 * or without Notion set up. Returns what was set, or null.
 */
export async function followMatterStatus(db: Db, matterId: string, opts: { api?: NotionApi } = {}): Promise<'Active' | 'Inactive' | null> {
  const [m] = await db.select({ pageId: matters.notionPageId }).from(matters).where(eq(matters.id, matterId))
  if (!m?.pageId) return null
  const notion = await loadNotion(db)
  if (!notionReady(notion)) return null
  const active = !(await matterClosed(db, matterId))
  const done = await setHubActive(opts.api ?? notionApi(notion.token!), notion.settings.clientHubId!, m.pageId, active)
  return done ? (active ? 'Active' : 'Inactive') : null
}

export interface ActiveMismatch { matterId: string, number: string, title: string, clientName: string, pageId: string, pageTitle: string, now: string | null, want: 'Active' | 'Inactive' }

/**
 * Client Hub pages whose Active / Inactive mark differs from their matter in
 * the app: an open matter's page should read Active, a closed one's Inactive.
 */
export async function activeMismatches(db: Db, opts: { api?: NotionApi } = {}): Promise<{ column: boolean, checked: number, wrong: ActiveMismatch[] }> {
  const notion = await loadNotion(db)
  if (!notionReady(notion)) throw fail(409, 'Notion is not set up yet. Connect it under Settings, Integrations.')
  const api = opts.api ?? notionApi(notion.token!)
  if (!(await hubHasActive(api, notion.settings.clientHubId!))) return { column: false, checked: 0, wrong: [] }
  const pages = await hubPages(api, notion.settings.clientHubId!, true)
  const rows = await db.select({
    matterId: matters.id, number: matters.number, title: matters.title, clientName: contacts.displayName, pageId: matters.notionPageId, closed: matterStatuses.isClosed
  }).from(matters).innerJoin(contacts, eq(contacts.id, matters.clientId)).innerJoin(matterStatuses, eq(matterStatuses.id, matters.statusId)).orderBy(asc(contacts.displayName), asc(matters.number))
  const byId = new Map(pages.map(p => [p.id, p]))
  const wrong: ActiveMismatch[] = []
  let checked = 0
  for (const r of rows) {
    const page = r.pageId ? byId.get(r.pageId) : undefined
    if (!page) continue
    checked++
    const want = r.closed ? 'Inactive' : 'Active'
    if ((page.status ?? '').toLowerCase() !== want.toLowerCase()) {
      wrong.push({ matterId: r.matterId, number: r.number, title: r.title, clientName: r.clientName, pageId: page.id, pageTitle: page.title, now: page.status ?? null, want })
    }
  }
  return { column: true, checked, wrong }
}

/**
 * Gives a matter its Client Hub page and task tag. A page or tag of that name
 * already in Notion is used as it is; only what is missing is added. Notion
 * is added to; only the page's Active / Inactive mark is set. Returns the plan as carried out.
 */
export async function createMatterNotion(db: Db, input: NotionCreate & { matterId: string }, opts: { api?: NotionApi } = {}) {
  const notion = await loadNotion(db)
  const api = opts.api ?? (notion.token ? notionApi(notion.token) : undefined)
  const plan = await planMatterNotion(db, input.matterId, { name: input.name, api })
  if (!input.page && !input.tag) throw fail(400, 'Tick the page, the tag, or both.')
  if (input.page && plan.page.problem) throw fail(400, plan.page.problem)
  const [before] = await db.select({ notionName: matters.notionName, notionPageId: matters.notionPageId, notionTag: matters.notionTag }).from(matters).where(eq(matters.id, input.matterId))

  const active = !(await matterClosed(db, input.matterId))
  const after = { notionName: plan.name, notionPageId: before!.notionPageId, notionTag: before!.notionTag }
  const made = { page: false, tag: false, tasksView: false, pageUrl: null as string | null, viewProblem: null as string | null }
  if (input.page && plan.page.action === 'link') {
    after.notionPageId = plan.page.id
    // A page taken over follows the matter's Active / Inactive too; the link stands if it cannot.
    await setHubActive(api!, notion.settings.clientHubId!, plan.page.id!, active).catch(() => false)
  }
  if (input.page && plan.page.action === 'create') {
    const page = await createHubPage(api!, notion.settings.clientHubId!, { title: plan.name, active })
    after.notionPageId = page.id
    made.page = true
    made.pageUrl = page.url
    // Saved at once: were the tag to fail next, the new page must not be made a second time.
    await db.update(matters).set({ notionName: after.notionName, notionPageId: page.id, updatedAt: new Date() }).where(eq(matters.id, input.matterId))
  }
  if (input.tag) {
    const { tag, created } = await ensureTaskTag(api!, notion.settings.tasksId!, plan.tag.name)
    made.tag = created
    // The tag is only kept apart from the name while the two differ.
    after.notionTag = notionKey(tag) === notionKey(plan.name) ? null : tag
  }
  await db.update(matters).set({ ...after, updatedAt: new Date() }).where(eq(matters.id, input.matterId))
  if (made.page && after.notionPageId) {
    // The page's list of open tasks. The page and tag stand even if this cannot be added.
    try {
      await addTasksView(api!, after.notionPageId, notion.settings.tasksId!, after.notionTag ?? plan.name)
      made.tasksView = true
    }
    catch (e: any) {
      made.viewProblem = String(e?.statusMessage || e?.message || 'The open tasks list could not be added to the page.')
    }
  }
  return { plan, before: before!, after, made }
}
