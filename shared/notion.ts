import { z } from 'zod'

/**
 * Notion holds the firm's notes (the Client Hub database, one page per matter)
 * and tasks (the Work database, kept in step with ASJTasks). The app reads
 * from Notion; the one thing it adds there, when asked, is a page or a tag for
 * a matter that has none.
 */

/** Which Notion databases to read. */
export const NotionSettings = z.object({
  /** The Client Hub: one page per matter, each holding that matter's notes. */
  clientHubId: z.string().trim().max(100).nullable().default(null),
  clientHubName: z.string().trim().max(200).nullable().default(null),
  /** The task list synced from ASJTasks. */
  tasksId: z.string().trim().max(100).nullable().default(null),
  tasksName: z.string().trim().max(200).nullable().default(null)
})
export type NotionSettings = z.infer<typeof NotionSettings>

export const NotionSave = NotionSettings.partial().extend({
  /** A new internal integration secret; left out to keep the saved one. */
  token: z.string().trim().min(20, 'That does not look like a Notion secret').max(400).optional()
})
export type NotionSave = z.infer<typeof NotionSave>

const blank = (max: number) => z.string().trim().max(max).nullish().transform(v => v || null)

/** How one matter is tied to Notion. */
export const NotionLink = z.object({
  matterId: z.string().uuid(),
  /** The short name used for both the Client Hub page and the task tag. */
  notionName: blank(200),
  /** The Client Hub page that holds this matter's notes. */
  notionPageId: blank(100),
  /** The tag on this matter's tasks today, when it is not yet the same as the name. */
  notionTag: blank(200)
})
export type NotionLink = z.infer<typeof NotionLink>
export const NotionLinksSave = z.object({ links: z.array(NotionLink).min(1).max(2000) })

/** A request to give a matter its Client Hub page, its task tag, or both. */
export const NotionCreate = z.object({
  /** The name to go by; left out to use the matter's saved or proposed name. */
  name: z.string().trim().min(1).max(200).optional(),
  page: z.boolean().default(true),
  tag: z.boolean().default(true)
})
export type NotionCreate = z.infer<typeof NotionCreate>

/** What that request would do. keep: already tied · link: one of that name exists and would be used · create: a new one would be added. */
export interface NotionCreatePlan {
  matterId: string
  name: string
  page: { action: 'keep' | 'link' | 'create', title: string, id: string | null, problem: string | null }
  tag: { action: 'keep' | 'create', name: string }
}

export interface NotionTask {
  id: string
  name: string
  tags: string[]
  /** YYYY-MM-DD, or a full timestamp when the task has a time. */
  due: string | null
  priority: string | null
  repeat: string | null
  notes: string | null
  /** A web link saved on the task. */
  link: string | null
  /** Opens the task in ASJTasks. */
  appLink: string | null
  /** Opens the task in Notion. */
  url: string
  parentId: string | null
}

export interface NotionNote {
  id: string
  title: string
  type: string | null
  /** The day the note is about: its Created Date when set, else when it was made. */
  date: string
  editedAt: string
  url: string
}

export interface HubPage {
  id: string
  title: string
  url: string
  /** The Clio matter number found in the page's Clio Matter Link, when it has one. */
  clioId: number | null
  /** The page's Active / Inactive mark, when the Client Hub has that column. */
  status?: string | null
}

/** What a matter or client page shows from Notion. */
export interface MatterNotion {
  /** not-connected: no secret saved · not-linked: this matter has no page or tag yet · ok */
  state: 'not-connected' | 'not-linked' | 'ok'
  matterId: string
  matterTitle: string
  notionName: string | null
  tag: string | null
  pageUrl: string | null
  tasks: NotionTask[]
  notes: NotionNote[]
  /** Set when Notion could not be read; whatever was read is still returned. */
  problem: string | null
  readAt: string
}

/** Lower-case words only, so "Northwind Holdings, LLC" and "northwind holdings llc" compare equal. */
export const notionKey = (s: string | null | undefined) =>
  (s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim()

/** The same, without the company endings that pages and tags usually leave off. */
export const looseKey = (s: string | null | undefined) =>
  notionKey(s).replace(/\b(llc|l l c|inc|incorporated|corp|corporation|co|company|ltd|limited|gmbh|pllc|lp|llp|the)\b/g, ' ').replace(/\s+/g, ' ').trim()

/** The Clio matter number inside a link such as https://app.clio.com/nc/#/matters/1234567. */
export function clioIdFromLink(link: string | null | undefined): number | null {
  const m = /matters\/(\d{3,})/.exec(link ?? '')
  return m ? Number(m[1]) : null
}

export interface LinkMatter {
  id: string
  number: string
  title: string
  clientId: string
  clientName: string
  clioId: number | null
  notionName: string | null
  notionPageId: string | null
  notionTag: string | null
}
export interface LinkSuggestion {
  matterId: string
  notionName: string
  notionPageId: string | null
  notionTag: string | null
  /** Why the page was chosen, in a few words. */
  reason: string | null
}

/**
 * Proposes a name, page and tag for every matter that is missing one.
 * A page is matched on its Clio link first, then on its title: "Client -
 * Matter", or the plain client name for a client's only or general matter. Nothing is proposed twice: a page already tied to a
 * matter is never offered to another.
 */
export function suggestLinks(matters: LinkMatter[], pages: HubPage[], tags: string[]): LinkSuggestion[] {
  const perClient = new Map<string, number>()
  for (const m of matters) perClient.set(m.clientId, (perClient.get(m.clientId) ?? 0) + 1)
  const taken = new Set(matters.map(m => m.notionPageId).filter(Boolean) as string[])
  const byClio = new Map(pages.filter(p => p.clioId).map(p => [p.clioId!, p]))
  const index = (key: (s: string) => string) => {
    const map = new Map<string, HubPage | null>()
    // Two pages with the same name cannot be told apart, so neither is offered.
    for (const p of pages) map.set(key(p.title), map.has(key(p.title)) ? null : p)
    map.delete('')
    return map
  }
  const exact = index(notionKey)
  const loose = index(looseKey)
  const tagFor = (...names: (string | null)[]) => {
    for (const name of names) {
      const hit = name && (tags.find(t => notionKey(t) === notionKey(name)) ?? tags.find(t => looseKey(t) === looseKey(name)))
      if (hit) return hit
    }
    return null
  }

  const out: LinkSuggestion[] = []
  for (const m of matters) {
    if (m.notionPageId && m.notionName) continue
    // A client's only matter, or its general one, goes by the plain client name.
    const alone = perClient.get(m.clientId) === 1 || /^general\b/i.test(m.title.trim())
    const full = `${m.clientName} - ${m.title}`
    let page: HubPage | null = null
    let reason: string | null = null
    const tryPage = (p: HubPage | null | undefined, why: string) => {
      if (page || !p || taken.has(p.id)) return
      page = p
      reason = why
    }
    if (!m.notionPageId) {
      if (m.clioId) tryPage(byClio.get(m.clioId), 'Same Clio matter')
      tryPage(exact.get(notionKey(full)), 'Same client and matter name')
      tryPage(loose.get(looseKey(full)), 'Same client and matter name')
      if (alone) {
        tryPage(exact.get(notionKey(m.clientName)), 'Same client name')
        tryPage(loose.get(looseKey(m.clientName)), 'Same client name')
      }
    }
    const found = page as HubPage | null
    if (found) taken.add(found.id)
    const notionName = m.notionName ?? found?.title ?? (alone ? m.clientName : full)
    const notionTag = m.notionTag ?? tagFor(notionName, found?.title ?? null, alone ? m.clientName : null)
    if (!found && !notionTag && m.notionName) continue
    out.push({ matterId: m.id, notionName, notionPageId: m.notionPageId ?? found?.id ?? null, notionTag, reason })
  }
  return out
}

export interface PastedRow { number: string, notionName: string | null, page: string | null, tag: string | null }

/**
 * Reads rows copied out of the names sheet (tabs between columns) or a CSV of
 * it. The header row says which column is which, so column order is free.
 */
export function parseNamesPaste(text: string): { rows: PastedRow[], problem: string | null } {
  const lines = text.replace(/\r/g, '').split('\n').filter(l => l.trim())
  if (lines.length < 2) return { rows: [], problem: 'Copy the sheet with its header row, then paste it here.' }
  const split = (line: string) => {
    if (line.includes('\t')) return line.split('\t').map(c => c.trim())
    const cells: string[] = []
    let cur = ''
    let quoted = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++ }
        else if (ch === '"') quoted = false
        else cur += ch
      }
      else if (ch === '"') quoted = true
      else if (ch === ',') { cells.push(cur.trim()); cur = '' }
      else cur += ch
    }
    cells.push(cur.trim())
    return cells
  }
  const head = split(lines[0]!).map(h => h.toLowerCase())
  const col = (test: (h: string) => boolean) => head.findIndex(test)
  const iNumber = col(h => h.startsWith('matter #') || h === 'matter number' || h === '#')
  const iName = col(h => h.includes('notion name'))
  const iPage = col(h => h.includes('existing') && h.includes('page'))
  const iTag = col(h => h.includes('existing') && h.includes('tag'))
  if (iNumber < 0 || iName < 0) return { rows: [], problem: 'The first row needs a "Matter #" column and a "Proposed Notion name" column.' }
  const rows: PastedRow[] = []
  for (const line of lines.slice(1)) {
    const c = split(line)
    const number = (c[iNumber] ?? '').replace(/^#/, '').trim()
    if (!number) continue
    const cell = (i: number) => (i >= 0 && c[i] && !/^(none|n\/a|-|—)$/i.test(c[i]!) ? c[i]! : null)
    rows.push({ number, notionName: cell(iName), page: cell(iPage), tag: cell(iTag) })
  }
  return { rows, problem: rows.length ? null : 'No rows with a matter number were found.' }
}

/** Soonest first; tasks without a date last; then by priority. */
export function sortTasks<T extends Pick<NotionTask, 'due' | 'priority' | 'name'>>(tasks: T[]): T[] {
  const rank = (p: string | null) => ({ high: 0, medium: 1, low: 2 }[(p ?? '').toLowerCase()] ?? 3)
  return [...tasks].sort((a, b) =>
    (a.due ?? '9999').slice(0, 10).localeCompare((b.due ?? '9999').slice(0, 10)) || rank(a.priority) - rank(b.priority) || a.name.localeCompare(b.name))
}

/** overdue · today · soon (within a week) · later · none */
export function dueState(due: string | null, today: string): 'overdue' | 'today' | 'soon' | 'later' | 'none' {
  if (!due) return 'none'
  const d = due.slice(0, 10)
  if (d < today) return 'overdue'
  if (d === today) return 'today'
  const week = new Date(`${today}T00:00:00Z`)
  week.setUTCDate(week.getUTCDate() + 7)
  return d <= week.toISOString().slice(0, 10) ? 'soon' : 'later'
}
