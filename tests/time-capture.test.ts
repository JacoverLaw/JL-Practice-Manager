/** Drafting time from sent email and meetings: the pure parts, then against a real Postgres database and a stand-in Google. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, type Server } from 'node:http'
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { captureItems, captureRules, contacts, matterContacts, matterStatuses, matters, timeEntries, users } from '../server/db/schema'
import { acceptDraft, captureDays, listDrafts, loadMatchContext, matchItem, ownFilter, skipFilter, whoFor } from '../server/utils/timeCapture'
import { googleToken, saveGoogle, loadGoogle, type GoogleApi } from '../server/utils/google'
import {
  CaptureRunInput, addDays, cleanSubject, draftDescription, estimateMinutes, firmDay, groupDrafts, parseAddressList, startOfFirmDay,
  type CaptureItemView
} from '../shared/timeCapture'

describe('reading email headers', () => {
  it('reads names and addresses, quoted commas included', () => {
    expect(parseAddressList('"Doe, Jane" <Jane@EB.com>, bob@cmyk.games, Not An Address, <x@y.org>')).toEqual([
      { email: 'jane@eb.com', name: 'Doe, Jane' },
      { email: 'bob@cmyk.games', name: null },
      { email: 'x@y.org', name: null }
    ])
    expect(parseAddressList('')).toEqual([])
  })
  it('strips reply and forward prefixes', () => {
    expect(cleanSubject('RE: Fwd:  FW: WAVELENGTH takedown')).toBe('WAVELENGTH takedown')
    expect(cleanSubject('Re[2]: BRITANNICA renewals')).toBe('BRITANNICA renewals')
    expect(cleanSubject('Regarding the mark')).toBe('Regarding the mark')
  })
  it('works in Chicago days', () => {
    expect(firmDay(new Date('2026-12-03T04:30:00Z'))).toBe('2026-12-02')
    expect(startOfFirmDay('2026-12-02').toISOString()).toBe('2026-12-02T06:00:00.000Z')
    expect(startOfFirmDay('2026-07-01').toISOString()).toBe('2026-07-01T05:00:00.000Z')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  })
  it('keeps a capture to two weeks', () => {
    expect(CaptureRunInput.safeParse({ from: '2026-12-01', to: '2026-12-14' }).success).toBe(true)
    expect(CaptureRunInput.safeParse({ from: '2026-12-01', to: '2026-12-15' }).success).toBe(false)
    expect(CaptureRunInput.safeParse({ from: '2026-12-02', to: '2026-12-01' }).success).toBe(false)
  })
  it('knows the firm\'s own and skipped addresses', () => {
    const own = ownFilter('aric@jacoverlaw.com')
    expect(own('aric@jacoverlaw.com')).toBe(true)
    expect(own('docketing@jacoverlaw.com')).toBe(true)
    expect(own('client@eb.com')).toBe(false)
    expect(ownFilter('someone@gmail.com')('friend@gmail.com')).toBe(false)
    const skip = skipFilter(['@altlegal.com', 'billing@vendor.com'])
    expect(skip('support@altlegal.com')).toBe(true)
    expect(skip('billing@vendor.com')).toBe(true)
    expect(skip('sales@vendor.com')).toBe(false)
  })
})

const item = (over: Partial<CaptureItemView>): CaptureItemView => ({
  id: randomBytes(4).toString('hex'), source: 'gmail', occurredAt: '2026-12-02T15:00:00Z', workedOn: '2026-12-02', subject: '', snippet: '',
  people: [{ email: 'jane@eb.com', name: 'Jane' }], durationMinutes: null, isCall: false, matterId: 'm1', who: 'client', reason: null, alternatives: [], ...over
})

describe('drafting entries', () => {
  it('estimates 0.2 for one email, 0.1 more for each after, plus meeting time', () => {
    expect(estimateMinutes([{ source: 'gmail', durationMinutes: null }])).toBe(12)
    expect(estimateMinutes([{ source: 'gmail', durationMinutes: null }, { source: 'gmail', durationMinutes: null }, { source: 'gmail', durationMinutes: null }])).toBe(24)
    expect(estimateMinutes([{ source: 'calendar', durationMinutes: 25 }])).toBe(30)
    expect(estimateMinutes([{ source: 'calendar', durationMinutes: 3 }])).toBe(12)
    expect(estimateMinutes(Array.from({ length: 30 }, () => ({ source: 'gmail' as const, durationMinutes: null })))).toBe(60)
  })
  it('writes the description in the firm\'s style', () => {
    expect(draftDescription([item({ subject: 'RE: BRITANNICA renewal in Mexico' })])).toBe('Email to client re: BRITANNICA renewal in Mexico')
    expect(draftDescription([
      item({ subject: 'Re: Office action for MERRIAM-WEBSTER', occurredAt: '2026-12-02T15:00:00Z' }),
      item({ subject: 'Office action for MERRIAM-WEBSTER', occurredAt: '2026-12-02T14:00:00Z' }),
      item({ subject: 'Brewtanica C&D', who: 'Chang Tsi', occurredAt: '2026-12-02T16:00:00Z' }),
      item({ source: 'calendar', subject: 'Renewal strategy', isCall: true, durationMinutes: 30, occurredAt: '2026-12-02T17:00:00Z' })
    ])).toBe('Emails with client re: Office action for MERRIAM-WEBSTER; email to Chang Tsi re: Brewtanica C&D; call with client re: Renewal strategy')
  })
  it('does not repeat "call" from a meeting title', () => {
    expect(draftDescription([item({ source: 'calendar', subject: 'Zoom call with Jane - renewal plan', isCall: true })])).toBe('Call with client re: renewal plan')
    expect(draftDescription([item({ source: 'calendar', subject: 'Meeting: ALIEN opposition', who: 'Graef' })])).toBe('Meeting with Graef re: ALIEN opposition')
  })
  it('makes one draft per matter per day, and groups unmatched mail by company', () => {
    const drafts = groupDrafts([
      item({ id: 'a', subject: 'One' }),
      item({ id: 'b', subject: 'Two' }),
      item({ id: 'c', workedOn: '2026-12-01', subject: 'Earlier' }),
      item({ id: 'd', matterId: null, people: [{ email: 'x@newco.com', name: null }], subject: 'Hello' }),
      item({ id: 'e', matterId: null, people: [{ email: 'y@newco.com', name: null }], subject: 'Again' }),
      item({ id: 'f', matterId: null, people: [{ email: 'p@gmail.com', name: null }], subject: 'Private' })
    ])
    expect(drafts.map(d => [d.workedOn, d.matterId, d.itemIds])).toEqual([
      ['2026-12-02', 'm1', ['a', 'b']],
      ['2026-12-02', null, ['d', 'e']],
      ['2026-12-02', null, ['f']],
      ['2026-12-01', 'm1', ['c']]
    ])
    expect(drafts[0]!.minutes).toBe(18)
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

/** A stand-in Google: the token endpoint, Gmail's list and get, and Calendar's events list. */
function fakeGoogle(state: { messages: any[], events: any[], seen: string[] }) {
  return createServer((req, res) => {
    const u = new URL(req.url!, 'http://x')
    state.seen.push(`${req.method} ${u.pathname}${u.search}`)
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    let raw = ''
    req.on('data', c => raw += c)
    req.on('end', () => {
      if (u.pathname === '/token') {
        const form = new URLSearchParams(raw)
        if (form.get('client_secret') !== 'good-secret') return send(401, { error: 'invalid_client' })
        if (form.get('grant_type') === 'refresh_token' && form.get('refresh_token') === 'revoked') return send(400, { error: 'invalid_grant' })
        return send(200, { access_token: `at-${state.seen.length}`, expires_in: 3600, ...(form.get('grant_type') === 'authorization_code' ? { refresh_token: 'rt-1' } : {}) })
      }
      if (req.headers.authorization?.startsWith('Bearer at-') !== true) return send(401, {})
      if (u.pathname === '/gmail/v1/users/me/profile') return send(200, { emailAddress: 'aric@jacoverlaw.com' })
      if (u.pathname === '/gmail/v1/users/me/messages') return send(200, { messages: state.messages.map(m => ({ id: m.id })) })
      const one = u.pathname.match(/^\/gmail\/v1\/users\/me\/messages\/(.+)$/)
      if (one) {
        expect(u.searchParams.get('format')).toBe('metadata')
        return send(200, state.messages.find(m => m.id === decodeURIComponent(one[1]!)))
      }
      if (u.pathname === '/calendar/v3/calendars/primary/events') return send(200, { items: state.events })
      send(404, {})
    })
  })
}
const mail = (id: string, at: string, to: string, subject: string, extra: object = {}) => ({
  id, internalDate: String(Date.parse(at)), snippet: 'Thanks &amp; regards', labelIds: ['SENT'],
  payload: { headers: [{ name: 'To', value: to }, { name: 'Subject', value: subject }] }, ...extra
})

suite('capturing time', () => {
  let db: ReturnType<typeof createDb>
  let server: Server
  let userId: string
  const ids = {} as Record<'eb' | 'jane' | 'counsel' | 'ebGeneral' | 'ebRenewals' | 'cmyk' | 'wavelength', string>
  const google = { messages: [] as any[], events: [] as any[], seen: [] as string[] }

  beforeAll(async () => {
    process.env.NUXT_SECRETS_KEY ||= randomBytes(32).toString('base64')
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    const [open] = await db.select().from(matterStatuses).where(eq(matterStatuses.name, 'Open'))
    const [eb] = await db.insert(contacts).values({ type: 'company', companyName: 'Encyclopaedia Britannica', displayName: 'Encyclopaedia Britannica', email: 'legal@eb.com' }).returning()
    const [jane] = await db.insert(contacts).values({ type: 'person', firstName: 'Jane', lastName: 'Doe', displayName: 'Jane Doe', email: 'jane@eb.com', companyId: eb!.id }).returning()
    const [cmyk] = await db.insert(contacts).values({ type: 'company', companyName: 'Palm Court LLC', displayName: 'Palm Court LLC', email: 'hello@cmyk.games' }).returning()
    const [counsel] = await db.insert(contacts).values({ type: 'person', firstName: 'Li', lastName: 'Wei', displayName: 'Li Wei', email: 'li@changtsi.com' }).returning()
    const mk = async (number: string, title: string, clientId: string) => (await db.insert(matters).values({ number, title, clientId, statusId: open!.id, openedOn: '2026-01-01', hourlyRateCents: 40000 }).returning())[0]!.id
    Object.assign(ids, {
      eb: eb!.id, jane: jane!.id, counsel: counsel!.id, cmyk: cmyk!.id,
      ebGeneral: await mk('2026-0001', 'General IP', eb!.id),
      ebRenewals: await mk('2026-0002', 'MERRIAM-WEBSTER Renewals', eb!.id),
      wavelength: await mk('2026-0003', 'General IP', cmyk!.id)
    })
    await db.insert(matterContacts).values({ matterId: ids.ebGeneral, contactId: counsel!.id, role: 'Local counsel' })

    server = fakeGoogle(google)
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    process.env.JLPM_GOOGLE_URL = `http://127.0.0.1:${(server.address() as any).port}`
  })
  afterAll(async () => {
    delete process.env.JLPM_GOOGLE_URL
    server?.close()
    await db?.$client.end()
  })

  it('signs in and refreshes with the client secret, and explains a revoked connection', async () => {
    await expect(googleToken({ clientId: 'c', clientSecret: 'bad' }, { code: 'x', redirectUri: 'http://127.0.0.1:3000/api/google/callback' })).rejects.toThrow(/Check the client ID and secret/)
    const s = await googleToken({ clientId: 'c', clientSecret: 'good-secret' }, { code: 'x', redirectUri: 'http://127.0.0.1:3000/api/google/callback' })
    expect(s.refreshToken).toBe('rt-1')
    expect(s.accessToken).toMatch(/^at-/)
    const again = await googleToken(s, { refreshToken: 'rt-1' })
    expect(again.refreshToken).toBe('rt-1')
    await expect(googleToken(s, { refreshToken: 'revoked' })).rejects.toThrow(/Connect again/)
    await saveGoogle(db, { ...s, expiresAt: Date.now() - 1 }, { accountLabel: 'aric@jacoverlaw.com', connectedAt: new Date() })
    expect((await loadGoogle(db)).secrets?.refreshToken).toBe('rt-1')
  })

  it('matches by matter number, the client, a contact on the matter, and the company domain', async () => {
    const ctx = await loadMatchContext(db)
    expect(matchItem(ctx, { subject: 'Re: 2026-0002 status', people: [{ email: 'someone@else.com', name: null }] }))
      .toMatchObject({ matterId: ids.ebRenewals, reason: 'Matter number 2026-0002 in the subject' })
    const byClient = matchItem(ctx, { subject: 'MERRIAM-WEBSTER renewal due', people: [{ email: 'jane@eb.com', name: 'Jane Doe' }] })
    expect(byClient.matterId).toBe(ids.ebRenewals)
    expect(byClient.reason).toBe('Jane Doe works for the client')
    expect(byClient.alternatives).toContain(ids.ebGeneral)
    expect(matchItem(ctx, { subject: 'Filing in China', people: [{ email: 'li@changtsi.com', name: null }] }))
      .toMatchObject({ matterId: ids.ebGeneral, reason: 'Li Wei is a local counsel on this matter' })
    expect(matchItem(ctx, { subject: 'Takedown', people: [{ email: 'new.person@cmyk.games', name: null }] }).matterId).toBe(ids.wavelength)
    expect(whoFor(ctx, ids.wavelength, [{ email: 'new.person@cmyk.games', name: 'New Person' }])).toBe('client')
    expect(whoFor(ctx, ids.ebGeneral, [{ email: 'li@changtsi.com', name: null }])).toBe('Li Wei')
    expect(matchItem(ctx, { subject: 'Lunch?', people: [{ email: 'pal@gmail.com', name: null }] }).matterId).toBeNull()
  })

  it('reads a day, leaves out the firm and skipped vendors, and drafts entries', async () => {
    google.messages = [
      mail('m1', '2026-12-02T15:00:00Z', 'Jane Doe <jane@eb.com>', 'Re: MERRIAM-WEBSTER renewal due'),
      mail('m2', '2026-12-02T16:00:00Z', 'jane@eb.com, docketing@jacoverlaw.com', 'MERRIAM-WEBSTER renewal filed'),
      mail('m3', '2026-12-02T17:00:00Z', 'docketing@jacoverlaw.com', 'Docket this'),
      mail('m4', '2026-12-02T18:00:00Z', 'support@altlegal.com', 'Invoice question'),
      mail('m5', '2026-12-02T19:00:00Z', 'pal@newclient.com', 'Your trademark question')
    ]
    google.events = [
      { id: 'e1', status: 'confirmed', summary: 'Call re: WAVELENGTH enforcement', hangoutLink: 'https://meet', start: { dateTime: '2026-12-02T20:00:00Z' }, end: { dateTime: '2026-12-02T20:25:00Z' }, attendees: [{ email: 'aric@jacoverlaw.com', self: true, responseStatus: 'accepted' }, { email: 'hello@cmyk.games', displayName: 'Palm Court' }] },
      { id: 'e2', status: 'confirmed', summary: 'Dentist', start: { dateTime: '2026-12-02T14:00:00Z' }, end: { dateTime: '2026-12-02T15:00:00Z' } },
      { id: 'e3', status: 'confirmed', summary: 'Declined', start: { dateTime: '2026-12-02T21:00:00Z' }, end: { dateTime: '2026-12-02T22:00:00Z' }, attendees: [{ email: 'aric@jacoverlaw.com', self: true, responseStatus: 'declined' }, { email: 'jane@eb.com' }] },
      { id: 'e4', status: 'confirmed', summary: 'Holiday', start: { date: '2026-12-02' }, end: { date: '2026-12-03' } },
      { id: 'e5', status: 'confirmed', summary: 'Tomorrow', start: { dateTime: '2099-12-02T21:00:00Z' }, end: { dateTime: '2099-12-02T22:00:00Z' }, attendees: [{ email: 'jane@eb.com' }] }
    ]
    const { googleApi } = await import('../server/utils/google')
    const api: GoogleApi = googleApi(db)
    const r = await captureDays(db, api, { from: '2026-12-02', to: '2026-12-02' }, { account: 'aric@jacoverlaw.com', options: { gmail: true, calendar: true, skip: ['@altlegal.com'] } })
    expect(r).toEqual({ read: 5, stored: 4 })
    // The access token had lapsed, so it was refreshed before reading.
    expect(google.seen.some(s => s.startsWith('POST /token'))).toBe(true)
    const q = google.seen.find(s => s.includes('/gmail/v1/users/me/messages?'))!
    expect(decodeURIComponent(q.replace(/\+/g, ' '))).toContain(`in:sent after:${Date.parse('2026-12-02T06:00:00Z') / 1000} before:${Date.parse('2026-12-03T06:00:00Z') / 1000}`)

    const view = await listDrafts(db, { from: '2026-12-02', to: '2026-12-02' })
    const eb = view.drafts.find(d => d.matterId === ids.ebRenewals)!
    expect(eb.itemIds).toHaveLength(2)
    expect(eb.minutes).toBe(18)
    expect(eb.description).toBe('Emails with client re: MERRIAM-WEBSTER renewal due; MERRIAM-WEBSTER renewal filed')
    const call = view.drafts.find(d => d.matterId === ids.wavelength)!
    expect(call.description).toBe('Call with client re: WAVELENGTH enforcement')
    expect(call.minutes).toBe(30)
    const unmatched = view.drafts.find(d => !d.matterId)!
    expect(view.items.find(i => i.id === unmatched.itemIds[0])!.snippet).toBe('Thanks & regards')
  })

  it('fills in a blank timer entry, adds new ones, learns corrections and never offers the same email twice', async () => {
    const [timer] = await db.insert(timeEntries).values({ matterId: ids.ebRenewals, userId, workedOn: '2026-12-02', minutes: 42, description: '' }).returning()
    let view = await listDrafts(db, { from: '2026-12-02', to: '2026-12-02' })
    expect(view.logged.map(e => e.id)).toContain(timer!.id)
    const eb = view.drafts.find(d => d.matterId === ids.ebRenewals)!
    await db.transaction(tx => acceptDraft(tx, userId, { itemIds: eb.itemIds, matterId: ids.ebRenewals, workedOn: '2026-12-02', minutes: 18, description: 'Emails with client re: renewal', billable: true, intoEntryId: timer!.id }))
    const [filled] = await db.select().from(timeEntries).where(eq(timeEntries.id, timer!.id))
    expect(filled).toMatchObject({ minutes: 42, description: 'Emails with client re: renewal' })

    // The unmatched email is put on a matter by hand: its address is remembered.
    const unmatched = view.drafts.find(d => !d.matterId)!
    const { entry, learned } = await db.transaction(tx => acceptDraft(tx, userId, { itemIds: unmatched.itemIds, matterId: ids.ebGeneral, workedOn: '2026-12-02', minutes: 12, description: 'Email to prospective client', billable: false }))
    expect(entry).toMatchObject({ minutes: 12, billable: false, rateCents: 40000 })
    expect(learned).toEqual(['pal@newclient.com'])
    expect(await db.select().from(captureRules)).toHaveLength(1)
    expect(matchItem(await loadMatchContext(db), { subject: 'Follow up', people: [{ email: 'pal@newclient.com', name: null }] }).matterId).toBe(ids.ebGeneral)

    await expect(db.transaction(tx => acceptDraft(tx, userId, { itemIds: eb.itemIds, matterId: ids.ebRenewals, workedOn: '2026-12-02', minutes: 6, description: 'again', billable: true })))
      .rejects.toThrow(/already turned into time/)

    // Reading the same day again brings back nothing already handled.
    const r = await captureDays(db, (await import('../server/utils/google')).googleApi(db), { from: '2026-12-02', to: '2026-12-02' }, { account: 'aric@jacoverlaw.com', options: { gmail: true, calendar: true, skip: ['@altlegal.com'] } })
    expect(r.stored).toBe(1)
    view = await listDrafts(db, { from: '2026-12-02', to: '2026-12-02' })
    expect(view.drafts.map(d => d.matterId)).toEqual([ids.wavelength])
    expect(view.acceptedCount).toBe(3)
    expect(await db.$count(captureItems)).toBe(4)
  })
})
