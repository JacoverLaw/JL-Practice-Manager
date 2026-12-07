/**
 * Intake sources: starting a prospect from an email, a form response or
 * pasted text, and reading the consult from the Calendar and Notion. Google,
 * Notion and Claude are stand-ins here.
 */
import { describe, it, expect } from 'vitest'
import { IntakeExtractInput, IntakeSuggestInput, formIdFromLink, htmlToText, toPrefill, trimQuoted, type IntakeExtract } from '../shared/intakeSources'
import { IntakeCreateInput, IntakeUpdateInput, touchesConflict } from '../shared/intake'
import { consultEvents, findMeetingNotes, formResponses, meetingNoteText, messageBody, responseText } from '../server/utils/intakeSources'
import type { GoogleApi } from '../server/utils/google'
import type { NotionApi } from '../server/utils/notion'

const extract = (over: Partial<IntakeExtract> = {}): IntakeExtract => ({
  isInquiry: true, type: 'company', firstName: 'Dana', lastName: 'Ruiz', companyName: 'Northwind Coffee Roasters LLC',
  email: 'dana@northwind.example', phone: '312-555-0100', jobTitle: 'Owner', title: 'EMBER & OAK trademark',
  source: 'Referral', referredBy: 'Sam Lee', description: 'Wants to register a coffee brand.', marks: 'EMBER & OAK',
  goodsServices: 'Coffee', deadline: 'Launch March 2027', otherParties: [{ name: 'Ember Roast Co.', role: 'Owner of a conflicting mark' }, { name: ' ', role: '' }],
  ...over
})

describe('reading a prospect from text', () => {
  it('fills a company prospect with the person who wrote', () => {
    const p = toPrefill(extract(), null, 'Email')
    expect(p.type).toBe('company')
    expect(p.companyName).toBe('Northwind Coffee Roasters LLC')
    expect(p.firstName).toBe('')
    expect(p.person).toEqual({ firstName: 'Dana', lastName: 'Ruiz', email: 'dana@northwind.example', phone: '312-555-0100', jobTitle: 'Owner' })
    expect(p.source).toBe('Referral')
    expect(p.otherParties).toEqual([{ name: 'Ember Roast Co.', role: 'Owner of a conflicting mark' }])
  })

  it('fills a person, drops a bad email, falls back on the source, and uses a matched contact', () => {
    const p = toPrefill(extract({ type: 'person', email: 'not an email', source: null }), { id: 'c1', displayName: 'Dana Ruiz' }, 'Email')
    expect(p.firstName).toBe('Dana')
    expect(p.companyName).toBe('')
    expect(p.email).toBe('')
    expect(p.source).toBe('Email')
    expect(p.contactId).toBe('c1')
  })

  it('keeps what Claude read inside what the form accepts', () => {
    const p = toPrefill(extract({ title: 'x'.repeat(900) }), null, null)
    expect(p.title).toHaveLength(300)
    const body = { ...p, person: p.person, gmailMessageId: 'abc123def' }
    expect(IntakeCreateInput.safeParse(body).success).toBe(true)
  })

  it('takes exactly one thing to read', () => {
    expect(IntakeExtractInput.safeParse({ gmailMessageId: '18c2f0a9b1d2e3f4' }).success).toBe(true)
    expect(IntakeExtractInput.safeParse({ text: 'short' }).success).toBe(false)
    expect(IntakeExtractInput.safeParse({ gmailMessageId: '18c2f0a9b1d2e3f4', text: 'x'.repeat(40) }).success).toBe(false)
    expect(IntakeSuggestInput.safeParse({ meetingNoteId: '2f1c3e4d-5a6b-7c8d-9e0f-1a2b3c4d5e6f' }).success).toBe(true)
    expect(IntakeSuggestInput.safeParse({}).success).toBe(false)
  })

  it('treats consult details as no change to the conflict check, and new names as a change', () => {
    expect(touchesConflict(IntakeUpdateInput.parse({ consultEventId: 'evt1', meetingNoteId: 'n1', consultNotes: 'x' }))).toBe(false)
    expect(touchesConflict(IntakeUpdateInput.parse({ otherParties: [{ name: 'Ember Roast Co.', role: 'Other' }] }))).toBe(true)
  })

  it('finds the form id in any of its links', () => {
    expect(formIdFromLink('https://docs.google.com/forms/d/1FAIpQLSexampleexampleexample12/edit#responses')).toBe('1FAIpQLSexampleexampleexample12')
    expect(formIdFromLink('https://docs.google.com/forms/d/e/1FAIpQLSexampleexampleexample12/viewform')).toBe('1FAIpQLSexampleexampleexample12')
    expect(formIdFromLink('https://example.com/form')).toBeNull()
  })
})

describe('email text', () => {
  const enc = (s: string) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_')

  it('prefers the plain part and leaves out attachments', () => {
    const body = messageBody({
      mimeType: 'multipart/mixed',
      parts: [
        { mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', body: { data: enc('Hi Aric,\nWe need a trademark.') } }, { mimeType: 'text/html', body: { data: enc('<p>Hi</p>') } }] },
        { mimeType: 'text/plain', filename: 'notes.txt', body: { data: enc('attachment') } }
      ]
    })
    expect(body).toBe('Hi Aric,\nWe need a trademark.')
  })

  it('turns HTML into text when there is no plain part', () => {
    expect(messageBody({ mimeType: 'text/html', body: { data: enc('<div>Hello&nbsp;there</div><p>A &amp; B</p><style>x{}</style>') } })).toBe('Hello there\nA & B')
    expect(htmlToText('a<br>b')).toBe('a\nb')
  })

  it('puts the quoted thread after the new message', () => {
    const t = trimQuoted('New question here.\n\nOn Tue, Dec 1, 2026 at 9:00 AM Aric Jacover <aric@x.example> wrote:\n> old')
    expect(t.startsWith('New question here.')).toBe(true)
    expect(t).toContain('[Earlier messages in the thread]')
  })
})

describe('Google Form responses', () => {
  const api: GoogleApi = async (path: string) => {
    if (path.endsWith('/responses')) {
      return {
        responses: [
          { responseId: 'resp_old_1', lastSubmittedTime: '2026-12-01T10:00:00Z', answers: { q2: { textAnswers: { answers: [{ value: 'Old Co' }] } } } },
          { responseId: 'resp_new_2', lastSubmittedTime: '2026-12-05T10:00:00Z', answers: { q3: { textAnswers: { answers: [{ value: 'dana@northwind.example' }] } }, q1: { textAnswers: { answers: [{ value: 'Dana Ruiz' }] } }, q2: { textAnswers: { answers: [{ value: 'Northwind' }] } } } }
        ]
      } as any
    }
    return {
      formId: 'form123',
      info: { title: 'Jacover Law intake' },
      items: [
        { title: 'Your name', questionItem: { question: { questionId: 'q1' } } },
        { title: 'Company name', questionItem: { question: { questionId: 'q2' } } },
        { title: 'Email address', questionItem: { question: { questionId: 'q3' } } }
      ]
    } as any
  }

  it('lists responses newest first, answers in the form\'s order, with a name and email', async () => {
    const { form, responses } = await formResponses(api, 'form123')
    expect(form.title).toBe('Jacover Law intake')
    expect(responses.map(r => r.id)).toEqual(['resp_new_2', 'resp_old_1'])
    expect(responses[0]!.answers.map(a => a.question)).toEqual(['Your name', 'Company name', 'Email address'])
    expect(responses[0]!.name).toBe('Dana Ruiz')
    expect(responses[0]!.email).toBe('dana@northwind.example')
    expect(responses[1]!.name).toBe('Old Co')
    expect(responseText(form, responses[0]!)).toContain('Your name\nDana Ruiz')
  })
})

describe('the consult on the Calendar', () => {
  it('finds each event once, leaves out all-day and cancelled ones, closest first', async () => {
    const now = new Date('2026-12-07T12:00:00Z')
    const asked: string[] = []
    const api: GoogleApi = async (_path, query) => {
      asked.push(String(query?.q))
      return {
        items: [
          { id: 'far', summary: 'Consult: Northwind', start: { dateTime: '2026-12-30T15:00:00Z' }, attendees: [{ email: 'dana@northwind.example', displayName: 'Dana Ruiz' }, { email: 'aric@x.example', self: true }] },
          { id: 'near', summary: 'Call with Dana', start: { dateTime: '2026-12-08T15:00:00Z' } },
          { id: 'allday', summary: 'Northwind launch', start: { date: '2026-12-09' } },
          { id: 'gone', status: 'cancelled', summary: 'x', start: { dateTime: '2026-12-08T10:00:00Z' } }
        ]
      } as any
    }
    const events = await consultEvents(api, ['dana@northwind.example', 'Northwind Coffee', 'ab'], now)
    expect(asked).toEqual(['dana@northwind.example', 'Northwind Coffee'])
    expect(events.map(e => e.id)).toEqual(['near', 'far'])
    expect(events[1]!.attendees).toEqual(['Dana Ruiz'])
  })
})

describe('Notion AI meeting notes', () => {
  const note = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
    object: 'block', id, type: 'meeting_notes', created_time: '2026-12-05T16:00:00Z',
    meeting_notes: { title: [{ plain_text: title }], status: 'notes_ready', children: { summary_block_id: `${id}-s`, notes_block_id: `${id}-n`, transcript_block_id: `${id}-t` }, ...extra }
  })

  it('lists notes naming the prospect first, then recent ones, using Notion\'s newer API version', async () => {
    const calls: { body: any, version?: string }[] = []
    const api: NotionApi = async (_m, _p, body: any, version) => {
      calls.push({ body, version })
      return { results: body.filter ? [note('a', 'Initial consultation Aric Jacover <> Galina')] : [note('b', 'Team sync'), note('a', 'Initial consultation Aric Jacover <> Galina')] } as any
    }
    const hits = await findMeetingNotes(api, ['Galina Petrova LLC'])
    expect(hits.map(h => [h.id, h.matched])).toEqual([['a', true], ['b', false]])
    expect(calls.every(c => c.version === '2026-03-11')).toBe(true)
    const words = calls[0]!.body.filter.filters.map((f: any) => f.filter.value.value)
    expect(words).toContain('Galina')
    expect(words).not.toContain('LLC')
  })

  it('reads the summary, the notes and the transcript as text', async () => {
    const api: NotionApi = async (_m, path) => {
      if (path === '/v1/blocks/a') return note('a', 'Consult with Galina', { calendar_event: { start_time: '2026-12-05T16:00:00Z' } }) as any
      const id = path.split('/')[3]
      const kids: Record<string, any[]> = {
        'a-s': [{ id: 's1', type: 'heading_3', heading_3: { rich_text: [{ plain_text: 'Action items' }] } }, { id: 's2', type: 'bulleted_list_item', has_children: true, bulleted_list_item: { rich_text: [{ plain_text: 'Search GALINA mark' }] } }],
        's2': [{ id: 's3', type: 'paragraph', paragraph: { rich_text: [{ plain_text: 'Class 3' }] } }],
        'a-n': [{ id: 'n1', type: 'to_do', to_do: { checked: true, rich_text: [{ plain_text: 'Quote $1,250 flat' }] } }],
        'a-t': []
      }
      return { results: kids[id!] ?? [], has_more: false, next_cursor: null } as any
    }
    const r = await meetingNoteText(api, 'a')
    expect(r.title).toBe('Consult with Galina')
    expect(r.at).toBe('2026-12-05T16:00:00Z')
    expect(r.text).toContain('## AI summary\n### Action items\n- Search GALINA mark\n  Class 3')
    expect(r.text).toContain('## Notes\n[x] Quote $1,250 flat')
    expect(r.text).not.toContain('Transcript')
  })

  it('says so when the note is not finished', async () => {
    const api: NotionApi = async (_m, path) => path === '/v1/blocks/a'
      ? { ...note('a', 'Consult'), meeting_notes: { title: [], status: 'transcription_in_progress', children: {} } } as any
      : { results: [], has_more: false } as any
    await expect(meetingNoteText(api, 'a')).rejects.toMatchObject({ statusMessage: expect.stringContaining('not finished') })
  })
})
