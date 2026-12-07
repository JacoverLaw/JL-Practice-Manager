import { eq } from 'drizzle-orm'
import { integrations } from '../db/schema'
import { NotionSettings, clioIdFromLink, notionKey, sortTasks, type HubPage, type NotionNote, type NotionTask } from '#shared/notion'
import { decryptSecret, encryptSecret } from './crypto'
import { getSetting, putSetting, deleteSetting } from './settings'
import { ledgerFail as fail } from './ledger'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * The firm's Notion: the Client Hub (notes) and the Work database (tasks).
 * Almost everything here reads. The two exceptions, at the foot of the file,
 * add a Client Hub page or a task tag for a matter that has none, and run only
 * when someone asks for it on a matter. Nothing in Notion is ever changed or
 * deleted. Notion is read when a page asks for it and the answer is kept for a
 * couple of minutes; nothing runs in the background.
 */

/** Pinned so a change on Notion's side cannot alter what comes back. */
export const NOTION_VERSION = '2025-09-03'

/** One call to Notion. Tests pass a stand-in. */
/** `version` overrides NOTION_VERSION for one call, for endpoints only a newer version has (AI meeting notes). */
export type NotionApi = <T = any>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown, version?: string) => Promise<T>

// ── Settings and secret ────────────────────────────────────────────────────

export async function loadNotion(db: Db | Tx) {
  const parsed = NotionSettings.safeParse(await getSetting(db, 'notion') ?? {})
  const settings = parsed.success ? parsed.data : NotionSettings.parse({})
  const [row] = await db.select().from(integrations).where(eq(integrations.key, 'notion')).limit(1)
  const token = row?.secretsEnc ? (JSON.parse(decryptSecret(row.secretsEnc)) as { token: string }).token : null
  return { settings, token, accountLabel: row?.accountLabel ?? null, connectedAt: row?.connectedAt ?? null }
}

export async function saveNotion(db: Db | Tx, settings: NotionSettings, token: string | undefined, label?: string | null) {
  await putSetting(db, 'notion', settings)
  const values: Partial<typeof integrations.$inferInsert> = { updatedAt: new Date() }
  if (token) Object.assign(values, { secretsEnc: encryptSecret(JSON.stringify({ token })), connectedAt: new Date() })
  if (label !== undefined) values.accountLabel = label
  await db.insert(integrations).values({ key: 'notion', ...values })
    .onConflictDoUpdate({ target: integrations.key, set: values })
  clearNotionCache()
}

/** Forgets the secret and which databases to read. The names and links on matters stay. */
export async function forgetNotion(db: Db | Tx) {
  await db.delete(integrations).where(eq(integrations.key, 'notion'))
  await deleteSetting(db, 'notion')
  clearNotionCache()
}

/** Ready to show tasks and notes: a secret and both databases chosen. */
export const notionReady = (n: Awaited<ReturnType<typeof loadNotion>>) => !!n.token && !!n.settings.clientHubId && !!n.settings.tasksId

// ── Talking to Notion ──────────────────────────────────────────────────────

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

/** The real API, using the saved secret. JLPM_NOTION_URL points at a stand-in when trying the app out; never set on the Mini. */
export function notionApi(token: string): NotionApi {
  const base = process.env.JLPM_NOTION_URL || 'https://api.notion.com'
  return async (method, path, body, version) => {
    for (let attempt = 0; ; attempt++) {
      let res: Response
      try {
        res = await fetch(`${base}${path}`, {
          method,
          headers: { 'authorization': `Bearer ${token}`, 'notion-version': version ?? NOTION_VERSION, ...(body ? { 'content-type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(20_000)
        })
      }
      catch {
        throw fail(502, 'Notion could not be reached. Check the internet connection and try again.')
      }
      // Notion allows about three calls a second and says how long to wait when that is passed.
      if (res.status === 429 && attempt < 2) {
        await wait(Math.min(3000, (Number(res.headers.get('retry-after')) || 1) * 1000))
        continue
      }
      if (res.status === 429) throw fail(503, 'Notion asked us to slow down. Try again in a minute.')
      if (res.status === 401) throw fail(409, 'Notion did not accept the secret. Check it under Settings, Integrations.')
      const json = await res.json().catch(() => null) as any
      if (res.status === 403 && method !== 'GET' && !/\/query$|\/search$/.test(path)) throw fail(409, 'Notion did not let the app add that. At notion.so/profile/integrations, open the JL Practice Manager integration and tick Insert content and Update content.')
      if (res.status === 404 || res.status === 403) throw fail(409, 'Notion says that page or database is not shared with the app. In Notion, open it, choose Connections, and add the app.')
      if (!res.ok || !json) throw fail(502, `Notion returned an error: ${String(json?.message ?? `status ${res.status}`).slice(0, 200)}`)
      return json
    }
  }
}

/** Follows Notion's paging to the end, up to `max` rows. */
async function all<T = any>(page: (cursor: string | undefined) => Promise<{ results: T[], has_more: boolean, next_cursor: string | null }>, max = 2000): Promise<T[]> {
  const out: T[] = []
  let cursor: string | undefined
  do {
    const r = await page(cursor)
    out.push(...r.results)
    cursor = r.has_more && r.next_cursor ? r.next_cursor : undefined
  } while (cursor && out.length < max)
  return out
}

const query = (api: NotionApi, dataSourceId: string, body: Record<string, unknown> = {}, max?: number) =>
  all(cursor => api('POST', `/v1/data_sources/${dataSourceId}/query`, { page_size: 100, ...body, ...(cursor ? { start_cursor: cursor } : {}) }), max)

// ── Reading property values ────────────────────────────────────────────────

const plain = (rich: any): string => Array.isArray(rich) ? rich.map((r: any) => r?.plain_text ?? '').join('').trim() : ''
type Props = Record<string, any>
/** A property by name, whatever its letter case. */
const prop = (props: Props, name: string) => props[Object.keys(props).find(k => k.toLowerCase() === name.toLowerCase()) ?? '']
const titleOf = (props: Props) => plain(Object.values(props).find((p: any) => p?.type === 'title')?.title)
function text(p: any): string | null {
  if (!p) return null
  const v = p.type === 'rich_text' ? plain(p.rich_text)
    : p.type === 'select' ? p.select?.name
      : p.type === 'status' ? p.status?.name
        : p.type === 'url' ? p.url
          : p.type === 'multi_select' ? (p.multi_select ?? []).map((o: any) => o.name).join(', ')
            : p.type === 'formula' ? (p.formula?.string ?? null)
              : null
  return v ? String(v) : null
}

// ── A short memory, so opening a page twice does not ask Notion twice ──────

const memory = new Map<string, { at: number, value: Promise<unknown> }>()
export function clearNotionCache() {
  memory.clear()
}
function remember<T>(key: string, ms: number, fresh: boolean, load: () => Promise<T>): Promise<T> {
  const hit = memory.get(key)
  if (hit && !fresh && Date.now() - hit.at < ms) return hit.value as Promise<T>
  const value = load()
  memory.set(key, { at: Date.now(), value })
  // A failed read is not remembered, so the next look tries again.
  value.catch(() => { if (memory.get(key)?.value === value) memory.delete(key) })
  return value
}
const SHORT = 2 * 60_000
const LONG = 30 * 60_000

// ── What the app reads ─────────────────────────────────────────────────────

/** Who the secret belongs to, which also proves Notion accepts it. */
export async function notionWorkspace(api: NotionApi): Promise<string> {
  const me = await api('GET', '/v1/users/me')
  return me?.bot?.workspace_name || me?.name || 'Notion'
}

export interface NotionSource { id: string, name: string }

/**
 * The databases shared with the app, for choosing the Client Hub and the task
 * list. Each Client Hub page carries its own small "Notes" database; names
 * that repeat like that are left out, since neither choice can be one of them.
 */
export async function listSources(api: NotionApi): Promise<NotionSource[]> {
  const found = await all(cursor => api('POST', '/v1/search', { filter: { property: 'object', value: 'data_source' }, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }), 1000)
  const rows = found.map((d: any) => ({ id: String(d.id), name: plain(d.title) || 'Untitled' }))
  const count = new Map<string, number>()
  for (const r of rows) count.set(notionKey(r.name), (count.get(notionKey(r.name)) ?? 0) + 1)
  return rows.filter(r => (count.get(notionKey(r.name)) ?? 0) <= 2).sort((a, b) => a.name.localeCompare(b.name))
}

/** Picks the likely Client Hub and task list by name, for the first setup. */
export function guessSources(sources: NotionSource[]) {
  const find = (...tests: RegExp[]) => {
    for (const t of tests) {
      const hits = sources.filter(s => t.test(s.name))
      if (hits.length === 1) return hits[0]!
    }
    return null
  }
  return { clientHub: find(/^client hub$/i, /client hub/i), tasks: find(/^work$/i, /asjtasks.*work|work.*asjtasks/i, /asjtasks/i, /^tasks$/i) }
}

/** Every page in the Client Hub. */
export function hubPages(api: NotionApi, clientHubId: string, fresh = false): Promise<HubPage[]> {
  return remember(`hub:${clientHubId}`, SHORT, fresh, async () => {
    const pages = await query(api, clientHubId)
    return pages.filter((p: any) => p.object === 'page' && !p.archived && !p.in_trash).map((p: any): HubPage => ({
      id: String(p.id),
      title: titleOf(p.properties ?? {}) || 'Untitled',
      url: String(p.url ?? ''),
      clioId: clioIdFromLink(prop(p.properties ?? {}, 'Clio Matter Link')?.url),
      status: activeColumn(p.properties ?? {}) ? text(prop(p.properties ?? {}, 'Status')) : null
    })).sort((a, b) => a.title.localeCompare(b.title))
  })
}

/** The tags tasks can carry, as the task database lists them. */
export function taskTags(api: NotionApi, tasksId: string, fresh = false): Promise<string[]> {
  return remember(`tags:${tasksId}`, SHORT, fresh, async () => {
    const source = await api('GET', `/v1/data_sources/${tasksId}`)
    const tags = prop(source?.properties ?? {}, 'Tags')
    return ((tags?.multi_select?.options ?? []) as { name: string }[]).map(o => o.name).sort((a, b) => a.localeCompare(b))
  })
}

/** Every task not yet done. One read serves every matter, since the list is short. */
export function openTasks(api: NotionApi, tasksId: string, fresh = false): Promise<NotionTask[]> {
  return remember(`tasks:${tasksId}`, SHORT, fresh, async () => {
    const rows = await query(api, tasksId, { filter: { property: 'Done', checkbox: { equals: false } } })
    return sortTasks(rows.filter((p: any) => p.object === 'page' && !p.archived && !p.in_trash).map((p: any): NotionTask => {
      const props: Props = p.properties ?? {}
      const due = prop(props, 'Due')?.date?.start ?? null
      return {
        id: String(p.id),
        name: titleOf(props) || 'Untitled task',
        tags: (prop(props, 'Tags')?.multi_select ?? []).map((o: any) => String(o.name)),
        due: due ? String(due) : null,
        priority: text(prop(props, 'Priority')),
        repeat: text(prop(props, 'Repeat')),
        notes: text(prop(props, 'Notes')),
        link: text(prop(props, 'Link')),
        appLink: text(prop(props, 'ASJTasks ID')),
        url: String(p.url ?? ''),
        parentId: prop(props, 'Parent item')?.relation?.[0]?.id ?? null
      }
    }))
  })
}

/** Tasks carrying a tag, compared without regard to case or punctuation. */
export const tasksTagged = (tasks: NotionTask[], tag: string | null) =>
  tag ? tasks.filter(t => t.tags.some(x => notionKey(x) === notionKey(tag))) : []

/**
 * The notes kept on one Client Hub page. Each page holds its own "Notes"
 * database, so this finds the databases on the page (remembered for a while,
 * as they rarely change) and reads their rows, newest first. Sub-pages written
 * straight onto the page count as notes too. `notNotes` names databases that
 * a page may show a view of without their rows being notes: the task list
 * and the Client Hub itself.
 */
export async function pageNotes(api: NotionApi, pageId: string, fresh = false, notNotes: (string | null | undefined)[] = []): Promise<NotionNote[]> {
  // A page can also show a view of another database, such as its "Open tasks" list of the task list. Those rows are not notes.
  const bare = (id: string | null | undefined) => String(id ?? '').replace(/-/g, '').toLowerCase()
  const skip = new Set(notNotes.map(bare).filter(Boolean))
  const found = await remember(`blocks:${pageId}`, LONG, fresh, async () => {
    const blocks = await all(cursor => api('GET', `/v1/blocks/${pageId}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`), 500)
    const sources: string[] = []
    for (const b of blocks.filter((b: any) => b.type === 'child_database')) {
      const database = await api('GET', `/v1/databases/${b.id}`)
      for (const s of database?.data_sources ?? []) sources.push(String(s.id))
    }
    const pages = blocks.filter((b: any) => b.type === 'child_page').map((b: any): NotionNote => ({
      id: String(b.id),
      title: String(b.child_page?.title || 'Untitled'),
      type: null,
      date: String(b.created_time ?? '').slice(0, 10),
      editedAt: String(b.last_edited_time ?? b.created_time ?? ''),
      url: `https://www.notion.so/${String(b.id).replace(/-/g, '')}`
    }))
    return { sources, pages }
  })
  return remember(`notes:${pageId}:${[...skip].sort().join(',')}`, SHORT, fresh, async () => {
    const notes: NotionNote[] = [...found.pages]
    for (const source of found.sources) {
      if (skip.has(bare(source))) continue
      const rows = await query(api, source, { sorts: [{ timestamp: 'created_time', direction: 'descending' }] }, 300)
      for (const p of rows as any[]) {
        if (p.object !== 'page' || p.archived || p.in_trash) continue
        const props: Props = p.properties ?? {}
        const dated = Object.entries(props).find(([k, v]: [string, any]) => v?.type === 'date' && /date/i.test(k) && v.date?.start)?.[1] as any
        notes.push({
          id: String(p.id),
          title: titleOf(props) || 'Untitled note',
          type: text(prop(props, 'Note type')),
          date: String(dated?.date?.start ?? p.created_time ?? '').slice(0, 10),
          editedAt: String(p.last_edited_time ?? p.created_time ?? ''),
          url: String(p.url ?? '')
        })
      }
    }
    return notes.sort((a, b) => b.date.localeCompare(a.date) || b.editedAt.localeCompare(a.editedAt))
  })
}

// ── The only writes: a page or a tag for a matter that has none ────────────

/**
 * Adds one page to the Client Hub, from the hub's default template when it has
 * one, so the page arrives with its own Notes database. Notion fills in the
 * template a few seconds after the page appears.
 */
/**
 * The Client Hub's Active / Inactive column: a select named Status offering
 * both. ("Matter Status", Notion's own workflow column, is left alone.)
 */
function activeColumn(props: Props): { key: string, active: string, inactive: string } | null {
  const key = Object.keys(props).find(k => k.toLowerCase() === 'status' && props[k]?.type === 'select')
  if (!key) return null
  const options = (props[key].select?.options ?? []) as { name: string }[]
  const active = options.find(o => o.name.toLowerCase() === 'active')?.name
  const inactive = options.find(o => o.name.toLowerCase() === 'inactive')?.name
  // A page as read back carries only its own value, not the column's options.
  if (!props[key].select?.options) return { key, active: 'Active', inactive: 'Inactive' }
  return active && inactive ? { key, active, inactive } : null
}

/** Whether the Client Hub has the Active / Inactive column. */
export async function hubHasActive(api: NotionApi, clientHubId: string): Promise<boolean> {
  const source = await api('GET', `/v1/data_sources/${clientHubId}`)
  return !!activeColumn(source?.properties ?? {})
}

/**
 * Marks a Client Hub page Active or Inactive, to follow its matter in the app.
 * Returns false when the Client Hub has no such column, so nothing was sent.
 */
export async function setHubActive(api: NotionApi, clientHubId: string, pageId: string, active: boolean): Promise<boolean> {
  const source = await api('GET', `/v1/data_sources/${clientHubId}`)
  const col = activeColumn(source?.properties ?? {})
  if (!col) return false
  await api('PATCH', `/v1/pages/${pageId}`, { properties: { [col.key]: { select: { name: active ? col.active : col.inactive } } } })
  clearNotionCache()
  return true
}

export async function createHubPage(api: NotionApi, clientHubId: string, input: { title: string, active?: boolean }): Promise<HubPage> {
  const source = await api('GET', `/v1/data_sources/${clientHubId}`)
  const props: Props = source?.properties ?? {}
  const titleName = Object.keys(props).find(k => props[k]?.type === 'title')
  if (!titleName) throw fail(409, 'The Client Hub has no title column to put the name in.')
  const col = input.active === undefined ? null : activeColumn(props)
  let template = false
  try {
    const list = await api('GET', `/v1/data_sources/${clientHubId}/templates`)
    template = (list?.templates ?? []).some((t: any) => t?.is_default)
  }
  catch {
    // No list of templates: the page is made plain.
  }
  const page = await api('POST', '/v1/pages', {
    parent: { type: 'data_source_id', data_source_id: clientHubId },
    properties: {
      [titleName]: { title: [{ text: { content: input.title } }] },
      ...(col ? { [col.key]: { select: { name: input.active ? col.active : col.inactive } } } : {})
    },
    ...(template ? { template: { type: 'default' } } : {})
  })
  clearNotionCache()
  return { id: String(page.id), title: input.title, url: String(page.url ?? `https://www.notion.so/${String(page.id).replace(/-/g, '')}`), clioId: null, status: col ? (input.active ? col.active : col.inactive) : null }
}

/**
 * Makes sure the task list offers a tag, and returns the tag as Notion spells
 * it. Every tag already there is sent back by its id, since Notion drops any
 * it is not told to keep.
 */
export async function ensureTaskTag(api: NotionApi, tasksId: string, name: string): Promise<{ tag: string, created: boolean }> {
  const source = await api('GET', `/v1/data_sources/${tasksId}`)
  const props: Props = source?.properties ?? {}
  const key = Object.keys(props).find(k => k.toLowerCase() === 'tags' && props[k]?.type === 'multi_select')
  if (!key) throw fail(409, 'The task list has no Tags column.')
  const options = (props[key].multi_select?.options ?? []) as { id?: string, name: string }[]
  const hit = options.find(o => notionKey(o.name) === notionKey(name))
  if (hit) return { tag: hit.name, created: false }
  if (options.some(o => !o.id)) throw fail(502, 'Notion did not say which tags exist, so none was added.')
  await api('PATCH', `/v1/data_sources/${tasksId}`, { properties: { [key]: { multi_select: { options: [...options.map(o => ({ id: o.id })), { name }] } } } })
  clearNotionCache()
  return { tag: name, created: true }
}

/**
 * Puts an "Open tasks" list on a Client Hub page: a live view of the task
 * list showing the unfinished tasks that carry the matter's tag, soonest
 * first. It is a view, not a copy, so Notion keeps it current.
 */
export async function addTasksView(api: NotionApi, pageId: string, tasksId: string, tag: string): Promise<void> {
  const source = await api('GET', `/v1/data_sources/${tasksId}`)
  const props: Props = source?.properties ?? {}
  const named = (name: string) => Object.keys(props).find(k => k.toLowerCase() === name)
  const [tags, done, due, priority] = [named('tags'), named('done'), named('due'), named('priority')]
  const title = Object.keys(props).find(k => props[k]?.type === 'title')
  if (!tags) throw fail(409, 'The task list has no Tags column.')
  const shown = [title, due, priority].filter((k): k is string => !!k && !!props[k]?.id)
  await api('POST', '/v1/views', {
    create_database: { parent: { type: 'page_id', page_id: pageId }, show_data_source_title: false },
    data_source_id: tasksId,
    name: 'Open tasks',
    type: 'table',
    filter: { and: [{ property: tags, multi_select: { contains: tag } }, ...(done ? [{ property: done, checkbox: { equals: false } }] : [])] },
    ...(due ? { sorts: [{ property: due, direction: 'ascending' }] } : {}),
    ...(shown.length ? { configuration: { type: 'table', properties: Object.keys(props).filter(k => props[k]?.id).map(k => ({ property_id: props[k].id, visible: shown.includes(k) })) } } : {})
  })
}
