/** Notion notes and tasks: the pure parts, then against a real Postgres database and a stand-in Notion. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, type Server } from 'node:http'
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { contacts, matterStatuses, matters } from '../server/db/schema'
import { planMatterNotion, createMatterNotion, followMatterStatus, activeMismatches } from '../server/utils/notionCreate'
import { addTasksView, clearNotionCache, createHubPage, ensureTaskTag, guessSources, hubPages, listSources, loadNotion, notionApi, notionReady, notionWorkspace, openTasks, pageNotes, saveNotion, forgetNotion, taskTags, tasksTagged, NOTION_VERSION } from '../server/utils/notion'
import { matterNotion } from '../server/utils/notionView'
import { NotionLinksSave, NotionSave, clioIdFromLink, dueState, looseKey, notionKey, parseNamesPaste, sortTasks, suggestLinks, type HubPage, type LinkMatter } from '../shared/notion'

const m = (over: Partial<LinkMatter> & { id: string }): LinkMatter => ({ number: over.id, title: 'General IP', clientId: `c-${over.id}`, clientName: 'Client', clioId: null, notionName: null, notionPageId: null, notionTag: null, ...over })
const page = (id: string, title: string, clioId: number | null = null): HubPage => ({ id, title, url: `https://notion.so/${id}`, clioId })

describe('comparing names', () => {
  it('ignores case, punctuation and accents', () => {
    expect(notionKey('Northwind Holdings, LLC')).toBe('northwind holdings llc')
    expect(notionKey('Encyclopædia  Britannica & Co.')).toBe(notionKey('encyclopædia britannica and co'))
    expect(notionKey('Café Olé')).toBe('cafe ole')
    expect(notionKey(null)).toBe('')
  })
  it('can leave off company endings', () => {
    expect(looseKey('Halcyon Robotics, Inc.')).toBe('halcyon robotics')
    expect(looseKey('The Verse Foundation')).toBe('verse foundation')
    expect(looseKey('Brightgini GmbH')).toBe('brightgini')
  })
  it('finds the Clio matter number in a link', () => {
    expect(clioIdFromLink('https://app.clio.com/nc/#/matters/1728394455')).toBe(1728394455)
    expect(clioIdFromLink('https://app.clio.com/nc/#/contacts/55')).toBeNull()
    expect(clioIdFromLink(null)).toBeNull()
  })
})

describe('proposing pages and tags', () => {
  const pages = [page('p1', 'Carraway'), page('p2', 'Northwind Holdings - Trademarks'), page('p3', 'Halcyon Robotics'), page('p4', 'Old name', 501), page('p5', 'Twin'), page('p6', 'Twin')]
  const tags = ['Halcyon Robotics', 'Northwind General', 'Carraway']

  it('matches a one-matter client on the client name, endings aside', () => {
    const [s] = suggestLinks([m({ id: '1', clientName: 'Halcyon Robotics, Inc.' })], pages, tags)
    expect(s).toMatchObject({ notionName: 'Halcyon Robotics', notionPageId: 'p3', notionTag: 'Halcyon Robotics', reason: 'Same client name' })
  })
  it('prefers the Clio link over any name', () => {
    const [s] = suggestLinks([m({ id: '1', clientName: 'Halcyon Robotics', clioId: 501 })], pages, tags)
    expect(s).toMatchObject({ notionPageId: 'p4', notionName: 'Old name', reason: 'Same Clio matter' })
  })
  it('matches a several-matter client only on "Client - Matter"', () => {
    const northwind = { clientId: 'northwind', clientName: 'Northwind Holdings' }
    const out = suggestLinks([m({ id: '1', ...northwind, title: 'Trademarks' }), m({ id: '2', ...northwind, title: 'Patents' })], pages, tags)
    expect(out[0]).toMatchObject({ notionPageId: 'p2', notionName: 'Northwind Holdings - Trademarks' })
    expect(out[1]).toMatchObject({ notionPageId: null, notionName: 'Northwind Holdings - Patents', notionTag: null })
  })
  it('gives a several-matter client\'s general matter the plain client name', () => {
    const c = { clientId: 'c', clientName: 'Carraway' }
    const out = suggestLinks([m({ id: '1', ...c, title: 'General IP' }), m({ id: '2', ...c, title: 'Opposition' })], pages, tags)
    expect(out[0]).toMatchObject({ notionPageId: 'p1', notionName: 'Carraway', notionTag: 'Carraway' })
    expect(out[1]).toMatchObject({ notionPageId: null, notionName: 'Carraway - Opposition' })
  })
  it('never offers a page that is already taken, or the same page twice', () => {
    const out = suggestLinks([
      m({ id: '1', clientName: 'Carraway', notionName: 'Carraway', notionPageId: 'p1' }),
      m({ id: '2', clientName: 'Carraway' }),
      m({ id: '3', clientName: 'Halcyon Robotics' }),
      m({ id: '4', clientName: 'Halcyon Robotics LLC' })
    ], pages, tags)
    expect(out.find(s => s.matterId === '1')).toBeUndefined()
    expect(out.find(s => s.matterId === '2')!.notionPageId).toBeNull()
    expect(out.find(s => s.matterId === '3')!.notionPageId).toBe('p3')
    expect(out.find(s => s.matterId === '4')!.notionPageId).toBeNull()
  })
  it('does not guess between two pages with the same name', () => {
    expect(suggestLinks([m({ id: '1', clientName: 'Twin' })], pages, tags)[0]!.notionPageId).toBeNull()
  })
  it('keeps what is already set and fills in the rest', () => {
    const [s] = suggestLinks([m({ id: '1', clientName: 'Carraway Foods', notionName: 'Carraway' })], pages, tags)
    expect(s).toMatchObject({ notionName: 'Carraway', notionTag: 'Carraway' })
  })
})

describe('pasting the names sheet', () => {
  it('reads tab-separated rows by their headings', () => {
    const text = 'Client in app\tMatter #\tMatter title\tProposed Notion name (page and tag)\tExisting Client Hub page\tPage change\tExisting task tag\n'
      + 'Ashgrove\t77\tGeneral\tAshgrove\tAshgrove\tKeep\tNone\n'
      + 'Ashgrove\t78\tKids\tAshgrove - Kids\t\tNew when needed\t\n'
    expect(parseNamesPaste(text)).toEqual({ problem: null, rows: [
      { number: '77', notionName: 'Ashgrove', page: 'Ashgrove', tag: null },
      { number: '78', notionName: 'Ashgrove - Kids', page: null, tag: null }
    ] })
  })
  it('reads a CSV with quoted commas', () => {
    const { rows } = parseNamesPaste('Matter #,Proposed Notion name,Existing Client Hub page,Existing task tag\n#30,"Lakeside Charities, Chicago","Lakeside ""LC"" Charities",Lakeside Charities')
    expect(rows).toEqual([{ number: '30', notionName: 'Lakeside Charities, Chicago', page: 'Lakeside "LC" Charities', tag: 'Lakeside Charities' }])
  })
  it('says what is missing', () => {
    expect(parseNamesPaste('hello').problem).toMatch(/header row/)
    expect(parseNamesPaste('Name\tThing\nA\tB').problem).toMatch(/Matter #/)
  })
})

describe('tasks', () => {
  it('sorts soonest first, undated last, then by priority', () => {
    const t = (name: string, due: string | null, priority: string | null = null) => ({ name, due, priority })
    expect(sortTasks([t('c', null), t('b', '2026-12-10', 'Low'), t('a', '2026-12-10', 'High'), t('d', '2026-12-01T09:00:00-06:00')]).map(x => x.name)).toEqual(['d', 'a', 'b', 'c'])
  })
  it('says how close a date is', () => {
    expect(dueState('2026-12-03', '2026-12-04')).toBe('overdue')
    expect(dueState('2026-12-04T17:00:00-06:00', '2026-12-04')).toBe('today')
    expect(dueState('2026-12-11', '2026-12-04')).toBe('soon')
    expect(dueState('2026-12-12', '2026-12-04')).toBe('later')
    expect(dueState(null, '2026-12-04')).toBe('none')
  })
})

describe('what can be saved', () => {
  it('turns blanks into nothing', () => {
    const id = '00000000-0000-4000-8000-000000000001'
    expect(NotionLinksSave.parse({ links: [{ matterId: id, notionName: '  ', notionPageId: undefined, notionTag: ' Carraway ' }] }).links[0])
      .toEqual({ matterId: id, notionName: null, notionPageId: null, notionTag: 'Carraway' })
  })
  it('refuses something too short to be a secret', () => {
    expect(NotionSave.safeParse({ token: 'abc' }).success).toBe(false)
    expect(NotionSave.safeParse({ clientHubId: 'x' }).success).toBe(true)
  })
})

// ── A stand-in Notion ──────────────────────────────────────────────────────

const rich = (s: string) => [{ plain_text: s }]
const HUB = 'ds-hub'
const WORK = 'ds-work'
const task = (id: string, name: string, tags: string[], over: Record<string, unknown> = {}) => ({
  object: 'page', id, url: `https://www.notion.so/${id}`, properties: {
    'Name': { type: 'title', title: rich(name) },
    'Tags': { type: 'multi_select', multi_select: tags.map(t => ({ name: t })) },
    'Done': { type: 'checkbox', checkbox: false },
    'Due': { type: 'date', date: null },
    'Priority': { type: 'select', select: null },
    'Notes': { type: 'rich_text', rich_text: [] },
    'Link': { type: 'url', url: null },
    'ASJTasks ID': { type: 'url', url: `asjtasks://task/${id}` },
    'Parent item': { type: 'relation', relation: [] },
    ...over
  }
})
const note = (id: string, name: string, created: string, over: Record<string, unknown> = {}) => ({
  object: 'page', id, url: `https://www.notion.so/${id}`, created_time: `${created}T15:00:00.000Z`, last_edited_time: `${created}T16:00:00.000Z`,
  properties: { 'Note Name': { type: 'title', title: rich(name) }, 'Note type': { type: 'select', select: { name: 'Call' } }, 'Created Date': { type: 'date', date: null }, ...over }
})

function standIn() {
  const calls: { method: string, path: string, body: any, headers: Record<string, unknown> }[] = []
  const state = { failTasks: false, throttle: 0, readOnly: false, template: true, noViews: false, noActive: false }
  const workTags = [{ id: 'opt-1', name: 'Halcyon Robotics' }, { id: 'opt-2', name: 'Northwind General' }, { id: 'opt-3', name: 'Admin' }]
  const hub: any[] = [
    { object: 'page', id: 'page-halcyon', url: 'https://www.notion.so/halcyon', properties: { 'Client Name': { type: 'title', title: rich('Halcyon Robotics') }, 'Clio Matter Link': { type: 'url', url: 'https://app.clio.com/nc/#/matters/9001' }, 'Status': { type: 'select', select: { name: 'Active' } } } },
    { object: 'page', id: 'page-northwind', url: 'https://www.notion.so/northwind', properties: { 'Client Name': { type: 'title', title: rich('Northwind General') }, 'Clio Matter Link': { type: 'url', url: null }, 'Status': { type: 'select', select: null } } },
    { object: 'page', id: 'page-gone', url: 'https://www.notion.so/gone', in_trash: true, properties: { 'Client Name': { type: 'title', title: rich('Deleted') } } }
  ]
  const tasks = [
    task('t1', 'File statement of use', ['Halcyon Robotics'], { Due: { type: 'date', date: { start: '2026-12-20' } }, Priority: { type: 'select', select: { name: 'High' } } }),
    task('t2', 'Send engagement letter', ['halcyon robotics', 'Admin'], { Due: { type: 'date', date: { start: '2026-12-08' } } }),
    task('t3', 'Docket check', ['Northwind General']),
    task('t4', 'Untagged thing', [])
  ]
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', c => raw += c)
    req.on('end', () => {
      const path = req.url ?? ''
      const body = raw ? JSON.parse(raw) : null
      calls.push({ method: req.method!, path, body, headers: req.headers })
      const send = (status: number, json: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers })
        res.end(JSON.stringify(json))
      }
      const list = (results: unknown[], more: string | null = null) => send(200, { object: 'list', results, has_more: !!more, next_cursor: more })
      if (req.headers.authorization !== 'Bearer ntn_good_secret_0123456789') return send(401, { message: 'API token is invalid.' })
      if (state.throttle > 0) {
        state.throttle--
        return send(429, { message: 'slow down' }, { 'retry-after': '0' })
      }
      if (path === '/v1/users/me') return send(200, { name: 'JL Practice Manager', bot: { workspace_name: 'Example Law' } })
      if (path === '/v1/search') {
        return list([
          { object: 'data_source', id: HUB, title: rich('Client Hub') }, { object: 'data_source', id: WORK, title: rich('Work') },
          { object: 'data_source', id: 'n1', title: rich('Notes') }, { object: 'data_source', id: 'n2', title: rich('Notes') }, { object: 'data_source', id: 'n3', title: rich('Notes') }
        ])
      }
      // The Client Hub comes back in two pages, to prove paging is followed.
      if (path === `/v1/data_sources/${HUB}/query`) return body.start_cursor ? list(hub.slice(1)) : list(hub.slice(0, 1), 'next')
      if (path === `/v1/data_sources/${WORK}/query`) return state.failTasks ? send(500, { message: 'boom' }) : list(tasks)
      if (path === `/v1/data_sources/${WORK}` && req.method === 'PATCH') {
        if (state.readOnly) return send(403, { message: 'Insufficient permissions for this endpoint.' })
        // Like Notion: the list sent replaces the list held, so a tag left out is lost.
        workTags.splice(0, workTags.length, ...body.properties.Tags.multi_select.options.map((o: any, i: number) => o.id ? workTags.find(t => t.id === o.id)! : { id: `opt-new-${i}`, name: o.name }))
        return send(200, {})
      }
      if (path === `/v1/data_sources/${WORK}`) return send(200, { properties: { Name: { id: 'p-name', type: 'title' }, Tags: { id: 'p-tags', type: 'multi_select', multi_select: { options: workTags } }, Done: { id: 'p-done', type: 'checkbox' }, Due: { id: 'p-due', type: 'date' }, Priority: { id: 'p-prio', type: 'select' } } })
      if (path === '/v1/views' && req.method === 'POST') return state.noViews ? send(400, { message: 'views are not available' }) : send(200, { object: 'view', id: 'view-1' })
      if (path === `/v1/data_sources/${HUB}`) {
        return send(200, { properties: {
          'Client Name': { type: 'title', title: {} }, 'Clio Matter Link': { type: 'url', url: {} },
          // Notion's own workflow column, which the app leaves alone.
          'Matter Status': { type: 'status', status: { options: [{ name: 'Active' }, { name: 'Closed' }] } },
          ...(state.noActive ? {} : { Status: { type: 'select', select: { options: [{ id: 's1', name: 'Inactive' }, { id: 's2', name: 'Active' }] } } })
        } })
      }
      if (path.startsWith('/v1/pages/') && req.method === 'PATCH') {
        const page = hub.find(p => p.id === path.slice('/v1/pages/'.length))
        if (!page) return send(404, { message: 'Could not find page' })
        page.properties.Status = { type: 'select', select: body.properties.Status.select }
        return send(200, { object: 'page', id: page.id })
      }
      if (path === `/v1/data_sources/${HUB}/templates`) return send(200, { templates: state.template ? [{ id: 'tpl', name: 'Client', is_default: true }] : [] })
      if (path === '/v1/pages' && req.method === 'POST') {
        if (state.readOnly) return send(403, { message: 'Insufficient permissions for this endpoint.' })
        const id = `page-new-${hub.length}`
        hub.push({ object: 'page', id, url: `https://www.notion.so/${id}`, properties: { 'Client Name': { type: 'title', title: rich(body.properties['Client Name'].title[0].text.content) }, 'Clio Matter Link': { type: 'url', url: body.properties['Clio Matter Link']?.url ?? null }, 'Status': { type: 'select', select: body.properties.Status?.select ?? null } } })
        return send(200, { object: 'page', id, url: `https://www.notion.so/${id}` })
      }
      if (path.startsWith('/v1/blocks/page-halcyon/children')) {
        return list([
          { id: 'b0', type: 'paragraph' },
          { id: 'db-notes', type: 'child_database', child_database: { title: 'Notes' } },
          // The page's "Open tasks" list: a view of the task list, which Notion also reports as a database on the page.
          { id: 'db-tasks-view', type: 'child_database', child_database: { title: 'Work' } },
          { id: 'aaaa-bbbb', type: 'child_page', child_page: { title: 'Loose page' }, created_time: '2026-10-01T12:00:00.000Z', last_edited_time: '2026-10-02T12:00:00.000Z' }
        ])
      }
      if (path.startsWith('/v1/blocks/page-northwind/children')) return send(404, { message: 'Could not find block' })
      if (path === '/v1/databases/db-tasks-view') return send(200, { data_sources: [{ id: 'DS-Work', name: 'Work' }] })
      if (path === '/v1/databases/db-notes') return send(200, { data_sources: [{ id: 'ds-halcyon-notes', name: 'Notes' }] })
      if (path === '/v1/data_sources/ds-halcyon-notes/query') {
        return list([
          note('n-new', 'Call with founder', '2026-12-01'),
          note('n-backdated', 'Kickoff', '2026-11-20', { 'Created Date': { type: 'date', date: { start: '2026-12-03' } } }),
          note('n-trash', 'Thrown away', '2026-12-04', { }),
          { object: 'page', id: 'n-arch', archived: true, properties: {} }
        ].filter(n => n.id !== 'n-trash'))
      }
      send(404, { message: `no stand-in for ${path}` })
    })
  })
  return { server, calls, state, workTags }
}

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('reading Notion', () => {
  let db: ReturnType<typeof createDb>
  let notion: ReturnType<typeof standIn>
  let server: Server
  let halcyon: string
  let northwind: string
  let bare: string
  const api = () => notionApi('ntn_good_secret_0123456789')

  beforeAll(async () => {
    process.env.NUXT_SECRETS_KEY = randomBytes(32).toString('base64')
    notion = standIn()
    server = notion.server
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    process.env.JLPM_NOTION_URL = `http://127.0.0.1:${(server.address() as any).port}`
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [client] = await db.insert(contacts).values({ type: 'company', displayName: 'Halcyon Robotics, Inc.', companyName: 'Halcyon Robotics, Inc.' }).returning()
    const [status] = await db.select().from(matterStatuses).limit(1)
    const base = { clientId: client!.id, statusId: status!.id, openedOn: '2026-09-01' }
    const rows = await db.insert(matters).values([
      { ...base, number: '36', title: 'General IP', notionName: 'Halcyon Robotics', notionPageId: 'page-halcyon' },
      { ...base, number: '34', title: 'Northwind', openedOn: '2026-09-02', notionName: 'Northwind Holdings', notionTag: 'Northwind General', notionPageId: 'page-northwind' },
      { ...base, number: '99', title: 'Nothing yet', openedOn: '2026-09-03' }
    ]).returning()
    halcyon = rows[0]!.id
    northwind = rows[1]!.id
    bare = rows[2]!.id
  })
  afterAll(async () => {
    delete process.env.JLPM_NOTION_URL
    await new Promise(r => server.close(r))
    await db.$client.end()
  })

  it('shows nothing, and asks Notion nothing, before it is connected', async () => {
    const [view] = await matterNotion(db, [halcyon])
    expect(view).toMatchObject({ state: 'not-connected', tasks: [], notes: [] })
    expect(notion.calls).toHaveLength(0)
  })

  it('refuses a secret Notion does not accept', async () => {
    await expect(notionWorkspace(notionApi('ntn_wrong_secret_0123456789'))).rejects.toMatchObject({ statusCode: 409 })
  })

  it('connects, keeps the secret encrypted, and picks the two databases by name', async () => {
    expect(await notionWorkspace(api())).toBe('Example Law')
    const sources = await listSources(api())
    // The per-page "Notes" databases are left out of the choice.
    expect(sources.map(s => s.name)).toEqual(['Client Hub', 'Work'])
    const guess = guessSources(sources)
    expect(guess).toMatchObject({ clientHub: { id: HUB }, tasks: { id: WORK } })
    await saveNotion(db, { clientHubId: HUB, clientHubName: 'Client Hub', tasksId: WORK, tasksName: 'Work' }, 'ntn_good_secret_0123456789', 'Example Law')
    const [{ secrets_enc: stored }] = await db.execute<{ secrets_enc: string }>(sql`select secrets_enc from integrations where key = 'notion'`)
    expect(stored).not.toContain('ntn_good')
    const loaded = await loadNotion(db)
    expect(loaded.token).toBe('ntn_good_secret_0123456789')
    expect(notionReady(loaded)).toBe(true)
  })

  it('sends the pinned version and only ever reads', async () => {
    expect(notion.calls.every(c => c.headers['notion-version'] === NOTION_VERSION)).toBe(true)
  })

  it('reads every Client Hub page across pages of results, skipping the trash', async () => {
    const pages = await hubPages(api(), HUB)
    expect(pages).toEqual([
      { id: 'page-halcyon', title: 'Halcyon Robotics', url: 'https://www.notion.so/halcyon', clioId: 9001, status: 'Active' },
      { id: 'page-northwind', title: 'Northwind General', url: 'https://www.notion.so/northwind', clioId: null, status: null }
    ])
  })

  it('reads the tags and the open tasks, and files tasks by tag whatever the letter case', async () => {
    expect(await taskTags(api(), WORK)).toEqual(['Admin', 'Halcyon Robotics', 'Northwind General'])
    const tasks = await openTasks(api(), WORK)
    const asked = notion.calls.find(c => c.path === `/v1/data_sources/${WORK}/query`)!
    expect(asked.body.filter).toEqual({ property: 'Done', checkbox: { equals: false } })
    expect(tasksTagged(tasks, 'Halcyon Robotics').map(t => t.name)).toEqual(['Send engagement letter', 'File statement of use'])
    expect(tasksTagged(tasks, 'Halcyon Robotics')[1]).toMatchObject({ due: '2026-12-20', priority: 'High', appLink: 'asjtasks://task/t1' })
    expect(tasksTagged(tasks, null)).toEqual([])
  })

  it('reads a page\'s notes from its own Notes database, newest first by the day they are about', async () => {
    // The view of the task list on the same page is left out: its rows are tasks, not notes.
    const notes = await pageNotes(api(), 'page-halcyon', false, [WORK, HUB])
    expect(notion.calls.some(c => /DS-Work/i.test(c.path) && c.path.endsWith('/query') && c.path !== `/v1/data_sources/${WORK}/query`)).toBe(false)
    expect(notes.map(n => [n.title, n.date, n.type])).toEqual([
      ['Kickoff', '2026-12-03', 'Call'],
      ['Call with founder', '2026-12-01', 'Call'],
      ['Loose page', '2026-10-01', null]
    ])
    expect(notes[2]!.url).toBe('https://www.notion.so/aaaabbbb')
  })

  it('remembers an answer for a short while, and asks again when told to', async () => {
    const count = () => notion.calls.filter(c => c.path === `/v1/data_sources/${WORK}/query`).length
    const before = count()
    await openTasks(api(), WORK)
    expect(count()).toBe(before)
    await openTasks(api(), WORK, true)
    expect(count()).toBe(before + 1)
  })

  it('waits and tries again when Notion says to slow down', async () => {
    notion.state.throttle = 2
    expect(await notionWorkspace(api())).toBe('Example Law')
    notion.state.throttle = 3
    await expect(notionWorkspace(api())).rejects.toMatchObject({ statusCode: 503 })
    notion.state.throttle = 0
  })

  it('puts tasks and notes on each matter', async () => {
    clearNotionCache()
    const views = await matterNotion(db, [halcyon, northwind, bare])
    const [a, b, c] = views
    expect(a).toMatchObject({ state: 'ok', tag: 'Halcyon Robotics', pageUrl: 'https://www.notion.so/halcyon', problem: null })
    expect(a!.tasks).toHaveLength(2)
    expect(a!.notes).toHaveLength(3)
    // The tag in use today wins over the name while the two still differ.
    expect(b).toMatchObject({ state: 'ok', tag: 'Northwind General', notionName: 'Northwind Holdings' })
    expect(b!.tasks.map(t => t.name)).toEqual(['Docket check'])
    // Its page is not shared with the app: the tasks still show, with the reason the notes do not.
    expect(b!.notes).toEqual([])
    expect(b!.problem).toMatch(/not shared with the app/)
    expect(c).toMatchObject({ state: 'not-linked', tasks: [], notes: [] })
  })

  it('still shows the notes when the task list cannot be read', async () => {
    clearNotionCache()
    notion.state.failTasks = true
    const [view] = await matterNotion(db, [halcyon])
    notion.state.failTasks = false
    expect(view!.tasks).toEqual([])
    expect(view!.notes).toHaveLength(3)
    expect(view!.problem).toMatch(/Notion returned an error: boom/)
  })

  it('never sends Notion anything but reads', async () => {
    const writes = notion.calls.filter(c => c.method !== 'GET' && !/\/query$|^\/v1\/search$/.test(c.path))
    expect(writes).toEqual([])
  })

  // ── Adding a page and a tag for a matter that has none ────────────────────

  const writes = () => notion.calls.filter(c => c.method !== 'GET' && !/\/query$|^\/v1\/search$/.test(c.path))

  it('says what adding a matter to Notion would do, without doing it', async () => {
    const plan = await planMatterNotion(db, bare)
    // The client has other matters and this is not its general one, so it goes by "Client - Matter".
    expect(plan).toMatchObject({
      name: 'Halcyon Robotics, Inc. - Nothing yet',
      page: { action: 'create', title: 'Halcyon Robotics, Inc. - Nothing yet', problem: null },
      tag: { action: 'create', name: 'Halcyon Robotics, Inc. - Nothing yet' }
    })
    expect(writes()).toEqual([])
    // A name another matter's page already goes by is refused before anything is sent.
    const taken = await planMatterNotion(db, bare, { name: 'halcyon robotics' })
    expect(taken.page.problem).toMatch(/already belongs to matter #36/)
    expect(taken.tag).toEqual({ action: 'keep', name: 'Halcyon Robotics' })
    await expect(createMatterNotion(db, { matterId: bare, name: 'halcyon robotics', page: true, tag: true })).rejects.toMatchObject({ statusCode: 400 })
    expect(writes()).toEqual([])
  })

  it('explains what to tick when the integration may only read', async () => {
    notion.state.readOnly = true
    await expect(createMatterNotion(db, { matterId: bare, name: 'Halcyon - Kids', page: true, tag: true })).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringMatching(/Insert content/) })
    notion.state.readOnly = false
    const [row] = await db.select().from(matters).where(eq(matters.id, bare))
    expect(row).toMatchObject({ notionName: null, notionPageId: null, notionTag: null })
  })

  it('adds the page from the template and the tag, keeping every tag already there', async () => {
    const done = await createMatterNotion(db, { matterId: bare, name: 'Halcyon - Kids', page: true, tag: true })
    expect(done.made).toMatchObject({ page: true, tag: true, tasksView: true, viewProblem: null })
    // The new page gets a live list of the matter's unfinished tasks, soonest first.
    const [viewCall] = writes().filter(c => c.path === '/v1/views').slice(-1)
    expect(viewCall!.body).toEqual({
      create_database: { parent: { type: 'page_id', page_id: done.after.notionPageId }, show_data_source_title: false },
      data_source_id: WORK, name: 'Open tasks', type: 'table',
      filter: { and: [{ property: 'Tags', multi_select: { contains: 'Halcyon - Kids' } }, { property: 'Done', checkbox: { equals: false } }] },
      sorts: [{ property: 'Due', direction: 'ascending' }],
      configuration: { type: 'table', properties: [{ property_id: 'p-name', visible: true }, { property_id: 'p-tags', visible: false }, { property_id: 'p-done', visible: false }, { property_id: 'p-due', visible: true }, { property_id: 'p-prio', visible: true }] }
    })
    const [post] = writes().filter(c => c.path === '/v1/pages').slice(-1)
    expect(post!.body).toEqual({
      parent: { type: 'data_source_id', data_source_id: HUB },
      // An open matter's page starts out Active, so it shows in the Client Hub's active view.
      properties: { 'Client Name': { title: [{ text: { content: 'Halcyon - Kids' } }] }, 'Status': { select: { name: 'Active' } } },
      template: { type: 'default' }
    })
    const [patch] = writes().filter(c => c.method === 'PATCH').slice(-1)
    expect(patch!.body.properties.Tags.multi_select.options).toEqual([{ id: 'opt-1' }, { id: 'opt-2' }, { id: 'opt-3' }, { name: 'Halcyon - Kids' }])
    expect(notion.workTags.map(t => t.name)).toEqual(['Halcyon Robotics', 'Northwind General', 'Admin', 'Halcyon - Kids'])
    const [row] = await db.select().from(matters).where(eq(matters.id, bare))
    // The tag is the same as the name, so it is not kept apart.
    expect(row).toMatchObject({ notionName: 'Halcyon - Kids', notionPageId: done.after.notionPageId, notionTag: null })
    const [view] = await matterNotion(db, [bare])
    expect(view).toMatchObject({ state: 'ok', tag: 'Halcyon - Kids', pageUrl: `https://www.notion.so/${row!.notionPageId}` })
  })

  it('adds nothing the second time', async () => {
    const before = writes().length
    const plan = await planMatterNotion(db, bare)
    expect(plan).toMatchObject({ page: { action: 'keep' }, tag: { action: 'keep', name: 'Halcyon - Kids' } })
    const done = await createMatterNotion(db, { matterId: bare, page: true, tag: true })
    expect(done.made).toMatchObject({ page: false, tag: false })
    expect(writes()).toHaveLength(before)
  })

  it('uses a page or tag of that name already in Notion instead of making another', async () => {
    const [extra] = await db.insert(matters).values({ clientId: (await db.select().from(matters).where(eq(matters.id, bare)))[0]!.clientId, statusId: (await db.select().from(matterStatuses).limit(1))[0]!.id, openedOn: '2026-09-04', number: '100', title: 'Admin' }).returning()
    await createHubPage(api(), HUB, { title: 'Spare Page' })
    const before = writes().length
    const plan = await planMatterNotion(db, extra!.id, { name: 'spare page' })
    expect(plan.page).toMatchObject({ action: 'link', title: 'Spare Page' })
    const done = await createMatterNotion(db, { matterId: extra!.id, name: 'spare page', page: true, tag: false })
    expect(done.made).toMatchObject({ page: false, tag: false })
    // The page taken over is only marked Active to follow its open matter.
    expect(writes().slice(before).map(c => [c.method, c.path, c.body])).toEqual([['PATCH', `/v1/pages/${done.after.notionPageId}`, { properties: { Status: { select: { name: 'Active' } } } }]])
    const marked = writes().length
    expect((await ensureTaskTag(api(), WORK, 'ADMIN'))).toEqual({ tag: 'Admin', created: false })
    expect(writes()).toHaveLength(marked)
  })

  it('makes a plain page when the Client Hub has no usual template', async () => {
    notion.state.template = false
    await createHubPage(api(), HUB, { title: 'Plain' })
    notion.state.template = true
    expect(writes().slice(-1)[0]!.body.template).toBeUndefined()
  })

  it('keeps the new page and tag when the open tasks list cannot be added', async () => {
    const [m5] = await db.insert(matters).values({ clientId: (await db.select().from(matters).where(eq(matters.id, bare)))[0]!.clientId, statusId: (await db.select().from(matterStatuses).limit(1))[0]!.id, openedOn: '2026-09-05', number: '101', title: 'Licensing' }).returning()
    notion.state.noViews = true
    const done = await createMatterNotion(db, { matterId: m5!.id, name: 'Halcyon - Licensing', page: true, tag: true })
    notion.state.noViews = false
    expect(done.made).toMatchObject({ page: true, tag: true, tasksView: false })
    expect(done.made.viewProblem).toMatch(/views are not available/)
    const [row] = await db.select().from(matters).where(eq(matters.id, m5!.id))
    expect(row!.notionPageId).toBe(done.after.notionPageId)
    await expect(addTasksView(api(), 'page-halcyon', WORK, 'Halcyon Robotics')).resolves.toBeUndefined()
  })

  it('follows the matter: Inactive once closed, Active again when reopened', async () => {
    const statuses = await db.select().from(matterStatuses)
    const closed = statuses.find(x => x.isClosed)!
    const open = statuses.find(x => !x.isClosed)!
    await db.update(matters).set({ statusId: closed.id }).where(eq(matters.id, halcyon))
    expect(await followMatterStatus(db, halcyon)).toBe('Inactive')
    const [patch] = writes().filter(c => c.method === 'PATCH' && c.path === '/v1/pages/page-halcyon').slice(-1)
    // Only the Status column is sent; Matter Status and everything else stay as they are.
    expect(patch!.body).toEqual({ properties: { Status: { select: { name: 'Inactive' } } } })
    // A matter without a page asks Notion nothing.
    const before = writes().length
    const [loose] = await db.insert(matters).values({ clientId: (await db.select().from(matters).where(eq(matters.id, halcyon)))[0]!.clientId, statusId: closed.id, openedOn: '2026-09-06', number: '102', title: 'Loose' }).returning()
    expect(await followMatterStatus(db, loose!.id)).toBeNull()
    expect(writes()).toHaveLength(before)

    // The check lists every page out of step: Northwind has no mark yet; Halcyon now matches.
    const check = await activeMismatches(db)
    expect(check.column).toBe(true)
    expect(check.wrong.map(w => [w.pageTitle, w.now, w.want])).toEqual([['Northwind General', null, 'Active']])
    await db.update(matters).set({ statusId: open.id }).where(eq(matters.id, halcyon))
    expect((await activeMismatches(db)).wrong.map(w => w.pageTitle).sort()).toEqual(['Halcyon Robotics', 'Northwind General'])
    expect(await followMatterStatus(db, halcyon)).toBe('Active')

    // A Client Hub with no Active / Inactive column is left alone.
    notion.state.noActive = true
    const quiet = writes().length
    expect(await followMatterStatus(db, halcyon)).toBeNull()
    expect(await activeMismatches(db)).toEqual({ column: false, checked: 0, wrong: [] })
    expect(writes()).toHaveLength(quiet)
    notion.state.noActive = false
  })

  it('only ever adds, apart from the Active / Inactive mark: nothing is deleted', async () => {
    expect(writes().every(c => (c.method === 'POST' && (c.path === '/v1/pages' || c.path === '/v1/views')) || (c.method === 'PATCH' && c.path === `/v1/data_sources/${WORK}`) || (c.method === 'PATCH' && c.path.startsWith('/v1/pages/') && Object.keys(c.body.properties).join() === 'Status'))).toBe(true)
    expect(notion.calls.some(c => c.method === 'DELETE')).toBe(false)
  })

  it('forgets the secret but keeps the links on matters', async () => {
    await forgetNotion(db)
    expect((await loadNotion(db)).token).toBeNull()
    const [row] = await db.select().from(matters).where(eq(matters.id, halcyon))
    expect(row).toMatchObject({ notionName: 'Halcyon Robotics', notionPageId: 'page-halcyon' })
  })
})
