import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import { INTAKE_PARTY_ROLES, INTAKE_SOURCES } from '#shared/intake'
import { IntakeExtract, IntakeSuggestions, SUGGEST_FIELDS, htmlToText, trimQuoted } from '#shared/intakeSources'
import { LETTER_FIELDS, TemplateMarks } from '#shared/intakeLetters'
import type { GoogleApi } from './google'
import type { NotionApi } from './notion'
import { ledgerFail as fail } from './ledger'
import { loadScanner } from './expenseFiles'
import { deleteSetting, getSetting, putSetting } from './settings'

/**
 * Reading a prospect's details from elsewhere: an email in Gmail, a Google
 * Form response, a consult on the Calendar, and the consult's Notion AI
 * meeting note. Everything here only reads; Claude fills in fields and the
 * user decides what is kept.
 */

// ── Claude ─────────────────────────────────────────────────────────────────

export type ExtractKind = 'email' | 'form' | 'text'

/** Reads text with Claude. Tests pass a stand-in. */
export interface IntakeReader {
  extract: (kind: ExtractKind, text: string) => Promise<IntakeExtract>
  suggest: (current: Record<string, unknown>, notes: string) => Promise<IntakeSuggestions>
  /** Marks the client-specific text in a past engagement letter, to turn it into a template. */
  templatize: (letter: string) => Promise<TemplateMarks>
}

const schemaOf = (s: z.ZodType) => {
  const { $schema: _, ...rest } = z.toJSONSchema(s) as Record<string, unknown>
  return rest
}

const today = () => new Date().toLocaleDateString('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: 'long', day: 'numeric' })

function extractPrompt(kind: ExtractKind) {
  const what = kind === 'email' ? 'an email sent to the firm' : kind === 'form' ? 'the answers to the firm\'s online intake form' : 'text the lawyer pasted in (an email, notes from a call, or a message)'
  return `Jacover Law is a small intellectual property law firm (trademarks, copyrights, IP licensing and disputes) run by Aric Jacover. Below is ${what}, from someone who may become a new client. Fill in the fields for the firm's intake record. Today is ${today()}.

- isInquiry: false if this is not someone asking about hiring the firm or describing legal work they need (for example a newsletter, a vendor, or an existing matter's routine mail).
- type: "company" if the would-be client is a business (even if a person wrote on its behalf), otherwise "person".
- firstName, lastName, email, phone, jobTitle: the person who is writing or dealing with the firm. Never Aric Jacover or anyone at Jacover Law. For a referral email from a third party introducing someone, use the person being introduced, if their details are given.
- companyName: the business's legal or trading name, if it is a business.
- title: what they need, in a few words, as a matter title. For example "EMBER & OAK trademark application" or "Copyright infringement letter from Getty Images".
- source: how they found the firm, one of: ${INTAKE_SOURCES.join(', ')}. "Referral" if someone referred them; null if the text does not say.
- referredBy: who referred them, if anyone.
- description: two to five plain sentences on what they want and the facts that matter, for the lawyer's notes.
- marks: the trademarks, brand names or logos involved, one per line, as written (in capitals if they write them that way).
- goodsServices: the products or services the marks are used for, in plain words.
- deadline: any date or event that matters, such as a launch, a response due date, or a filing deadline, as written.
- otherParties: other people or companies involved who should be searched in a conflict check, such as the owner of a conflicting mark, the other side in a dispute, a co-owner, or a related company. role is one of: ${INTAKE_PARTY_ROLES.join(', ')}. Leave out the would-be client, the firm, and the person who referred them.

Use null (or an empty list) for anything the text does not say. Do not guess.`
}

function suggestPrompt(current: Record<string, unknown>) {
  return `Jacover Law is a small intellectual property law firm run by Aric Jacover. Below are his notes, transcript or AI summary from a consult with a prospective client, and the intake record as it stands now. Propose updates to the intake record. He will accept or skip each one. Today is ${today()}.

The intake record now:
${JSON.stringify(current, null, 2)}

- summary: a short summary of the consult for his notes, as plain lines starting with "- ": what they want, the key facts, what he advised, what fee he quoted, and what happens next. Under 200 words.
- changes: one item per field the notes add to or correct. field is one of: ${Object.keys(SUGGEST_FIELDS).join(', ')}. value is the whole new value for that field (for description, marks and goodsServices, combine what is there with what is new; marks one per line). billingMode is hourly, flat_fee or mixed. hourlyRate and flatFee are plain dollar numbers such as 400 or 1250, only if he quoted them. why says in a few words what in the notes supports it. Leave out fields the notes do not change.
- newParties: people or companies named in the notes who should be searched in a conflict check and are not already listed, such as the owner of a conflicting mark, the other side, a co-owner or a related company. role is one of: ${INTAKE_PARTY_ROLES.join(', ')}. Never the prospect, the firm, or the referrer.
- followUps: open questions or things he said he would do, in a few words each. At most five.

Do not guess. If the notes say nothing new, return empty lists.`
}

const TEMPLATE_PROMPT = `Above is an engagement letter Jacover Law sent to one client. It will become a template for future clients. List every piece of text that is specific to this client, so it can be replaced by a field.

Fields (name: what it holds):
${Object.entries(LETTER_FIELDS).map(([k, v]) => `- ${k}: ${v}`).join('\n')}

- replacements: one item per piece of text. find is the exact text as it appears in the letter, copied character for character (same quotes, spacing and capitals), and never running across a line break. field is the field that replaces it. Every place a name or detail appears must be covered, so list each different wording once (for example the full company name, "Ms. Wormley", and "Kimberley" are three items).
- The client's address usually spans two or three lines: give the first line with field Address, and each further line with field null so it is deleted.
- Use Scope for the phrase describing the work, starting after "in connection with" and ending before the period.
- For the hourly rate, find only the amount such as "$400", with field Hourly rate.
- Leave the firm's own details (Aric Jacover, Jacover Law, its address, phone and email) untouched.
- Where a different client's name was left in by mistake (a name that is not this client's), still replace it with the field it stands for.`

/** The real reader: Claude, through the Anthropic API, with the firm's key (the same one that scans receipts). */
export function claudeIntakeReader(apiKey: string): IntakeReader {
  // JLPM_ANTHROPIC_URL points at a stand-in when trying the app out; never set on the Mini.
  const client = new Anthropic({ apiKey, maxRetries: 2, timeout: 120_000, baseURL: process.env.JLPM_ANTHROPIC_URL || undefined })
  async function ask<T>(schema: z.ZodType<T>, text: string, prompt: string): Promise<T> {
    let res
    try {
      res = await client.beta.messages.create({
        model: 'claude-opus-5-5',
        max_tokens: 6000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'low', format: { type: 'json_schema', schema: schemaOf(schema) } },
        messages: [{ role: 'user', content: [{ type: 'text', text: `<source>\n${text}\n</source>` }, { type: 'text', text: prompt }] }]
      } as never) as any
    }
    catch (e) {
      if (e instanceof Anthropic.AuthenticationError) throw fail(400, 'Anthropic turned down the API key. Check it under Settings, Integrations.')
      if (e instanceof Anthropic.RateLimitError) throw fail(429, 'Claude is busy. Try again in a minute.')
      if (e instanceof Anthropic.BadRequestError) throw fail(400, `Claude could not read this: ${e.message}`)
      if (e instanceof Anthropic.APIError) throw fail(502, 'Claude did not answer. Try again in a minute.')
      throw e
    }
    if (res.stop_reason === 'refusal') throw fail(422, 'Claude would not read this text. Fill the details in by hand.')
    const out = (res.content as any[]).flatMap(b => (b.type === 'text' ? [b.text as string] : [])).join('')
    let parsed: unknown
    try { parsed = JSON.parse(out) }
    catch { throw fail(502, 'Claude\'s answer was cut short. Try again.') }
    const ok = schema.safeParse(parsed)
    if (!ok.success) throw fail(502, 'Claude\'s answer was not in the expected shape. Try again.')
    return ok.data
  }
  return {
    extract: (kind, text) => ask(IntakeExtract, text, extractPrompt(kind)),
    suggest: (current, notes) => ask(IntakeSuggestions, notes, suggestPrompt(current)),
    templatize: letter => ask(TemplateMarks, letter, TEMPLATE_PROMPT)
  }
}

let stand: IntakeReader | null = null
/** For tests and trying the app out: replaces Claude. */
export function setIntakeReader(r: IntakeReader | null) {
  stand = r
}
export async function intakeReader(db: Parameters<typeof loadScanner>[0]): Promise<IntakeReader> {
  if (stand) return stand
  const { apiKey } = await loadScanner(db)
  if (!apiKey) throw fail(409, 'Reading needs Claude. Add an Anthropic API key under Settings, Integrations (the same key that scans receipts).')
  return claudeIntakeReader(apiKey)
}

// ── Gmail ──────────────────────────────────────────────────────────────────

export interface InboxMessage {
  id: string
  threadId: string
  from: string
  fromEmail: string
  subject: string
  date: string
  snippet: string
}

interface GmailPart { mimeType?: string, filename?: string, body?: { data?: string }, parts?: GmailPart[], headers?: { name: string, value: string }[] }
interface GmailMessage { id: string, threadId: string, internalDate: string, snippet?: string, payload?: GmailPart }

const header = (m: GmailMessage, name: string) => m.payload?.headers?.find(h => h.name.toLowerCase() === name.toLowerCase())?.value ?? ''
const decodeEntities = (s: string) => s.replace(/&#39;/g, '\'').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')

function splitFrom(from: string) {
  const m = from.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>/)
  return m ? { name: m[1]!.trim() || m[2]!, email: m[2]!.trim().toLowerCase() } : { name: from.trim(), email: from.trim().toLowerCase() }
}

function toInbox(m: GmailMessage): InboxMessage {
  const from = splitFrom(header(m, 'From'))
  return {
    id: m.id,
    threadId: m.threadId,
    from: from.name,
    fromEmail: from.email,
    subject: header(m, 'Subject').slice(0, 300),
    date: new Date(Number(m.internalDate)).toISOString(),
    snippet: decodeEntities(m.snippet ?? '').slice(0, 300)
  }
}

/** Recent mail to the firm, newest first, for choosing the one a prospect wrote. Leaves out sent mail, promotions and social. */
export async function inboxMessages(api: GoogleApi, search: string): Promise<InboxMessage[]> {
  const q = ['-in:sent -in:chats -category:promotions -category:social -category:updates', search ? search : 'newer_than:30d'].join(' ')
  const page = await api<{ messages?: { id: string }[] }>('/gmail/v1/users/me/messages', { q, maxResults: 25 })
  const ids = (page.messages ?? []).map(m => m.id)
  const messages = await Promise.all(ids.map(id => api<GmailMessage>(`/gmail/v1/users/me/messages/${encodeURIComponent(id)}`, {
    format: 'metadata', metadataHeaders: ['From', 'Subject']
  })))
  return messages.map(toInbox)
}

const b64 = (data: string) => Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')

/** The readable text of a message: its plain-text part, or its HTML part turned into text. */
export function messageBody(part: GmailPart | undefined): string {
  if (!part) return ''
  const plain: string[] = []
  const html: string[] = []
  const walk = (p: GmailPart) => {
    if (p.filename) return
    if (p.mimeType === 'text/plain' && p.body?.data) plain.push(b64(p.body.data))
    else if (p.mimeType === 'text/html' && p.body?.data) html.push(b64(p.body.data))
    for (const c of p.parts ?? []) walk(c)
  }
  walk(part)
  return (plain.length ? plain.join('\n\n') : htmlToText(html.join('\n\n'))).replace(/\r\n/g, '\n').trim()
}

/** One message, as text for Claude to read, with who sent it. */
export async function gmailText(api: GoogleApi, id: string) {
  const m = await api<GmailMessage>(`/gmail/v1/users/me/messages/${encodeURIComponent(id)}`, { format: 'full' })
  const info = toInbox(m)
  const body = trimQuoted(messageBody(m.payload))
  const text = [`From: ${header(m, 'From')}`, `To: ${header(m, 'To')}`, header(m, 'Cc') ? `Cc: ${header(m, 'Cc')}` : '', `Date: ${header(m, 'Date')}`, `Subject: ${info.subject}`, '', body].filter(l => l !== '').join('\n')
  return { ...info, text }
}

// ── Google Forms ───────────────────────────────────────────────────────────

export interface FormInfo { id: string, title: string }
export interface FormResponse {
  id: string
  submittedAt: string
  email: string | null
  /** The first answer that looks like a name, for the list. */
  name: string | null
  answers: { question: string, answer: string }[]
}

interface FormItem { title?: string, questionItem?: { question?: { questionId?: string } }, questionGroupItem?: { questions?: { questionId?: string, rowQuestion?: { title?: string } }[] } }

/** The form's title and its questions, by id. */
export async function readForm(api: GoogleApi, formId: string) {
  const form = await api<{ formId: string, info?: { title?: string, documentTitle?: string }, items?: FormItem[] }>(`/forms/v1/forms/${encodeURIComponent(formId)}`)
  const questions = new Map<string, string>()
  for (const item of form.items ?? []) {
    const id = item.questionItem?.question?.questionId
    if (id) questions.set(id, item.title ?? 'Question')
    for (const q of item.questionGroupItem?.questions ?? []) {
      if (q.questionId) questions.set(q.questionId, `${item.title ?? ''}: ${q.rowQuestion?.title ?? ''}`.trim())
    }
  }
  return { info: { id: form.formId ?? formId, title: form.info?.title || form.info?.documentTitle || 'Intake form' } as FormInfo, questions }
}

interface RawResponse {
  responseId: string
  createTime?: string
  lastSubmittedTime?: string
  respondentEmail?: string
  answers?: Record<string, { questionId?: string, textAnswers?: { answers?: { value?: string }[] }, fileUploadAnswers?: { answers?: { fileName?: string }[] } }>
}

/** Responses to the form, newest first, with each answer next to its question in the form's order. */
export async function formResponses(api: GoogleApi, formId: string): Promise<{ form: FormInfo, responses: FormResponse[] }> {
  const { info, questions } = await readForm(api, formId)
  const raw: RawResponse[] = []
  let pageToken: string | undefined
  do {
    const page = await api<{ responses?: RawResponse[], nextPageToken?: string }>(`/forms/v1/forms/${encodeURIComponent(formId)}/responses`, { pageSize: 200, pageToken })
    raw.push(...(page.responses ?? []))
    pageToken = page.nextPageToken
  } while (pageToken && raw.length < 2000)
  const order = [...questions.keys()]
  const responses = raw.map((r): FormResponse => {
    const answers = Object.entries(r.answers ?? {})
      .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
      .map(([qid, a]) => ({
        question: questions.get(qid) ?? 'Question',
        answer: [
          ...(a.textAnswers?.answers ?? []).map(x => x.value ?? ''),
          ...(a.fileUploadAnswers?.answers ?? []).map(x => `(file: ${x.fileName ?? 'upload'})`)
        ].filter(Boolean).join(', ')
      }))
      .filter(a => a.answer)
    const email = r.respondentEmail ?? answers.find(a => /e-?mail/i.test(a.question) && a.answer.includes('@'))?.answer ?? null
    const name = answers.find(a => /name/i.test(a.question) && !/company|business|mark|brand/i.test(a.question))?.answer
      ?? answers.find(a => /company|business/i.test(a.question))?.answer ?? null
    return { id: r.responseId, submittedAt: r.lastSubmittedTime ?? r.createTime ?? '', email, name, answers }
  })
  return { form: info, responses: responses.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt)) }
}

export const responseText = (form: FormInfo, r: FormResponse) =>
  [`Form: ${form.title}`, `Submitted: ${r.submittedAt}`, r.email ? `Email: ${r.email}` : '', '', ...r.answers.map(a => `${a.question}\n${a.answer}\n`)].filter(l => l !== '').join('\n')

// ── Calendar ───────────────────────────────────────────────────────────────

export interface CalendarHit {
  id: string
  summary: string
  start: string
  end: string | null
  attendees: string[]
  url: string | null
}

interface CalendarEvent {
  id: string
  status?: string
  summary?: string
  htmlLink?: string
  start?: { dateTime?: string, date?: string }
  end?: { dateTime?: string, date?: string }
  attendees?: { email?: string, displayName?: string, self?: boolean, resource?: boolean }[]
}

/**
 * Calendar events from six weeks back to three months ahead that mention the
 * prospect: their email among the guests, or their name in the event. Closest
 * to today first. All-day and cancelled events are left out.
 */
export async function consultEvents(api: GoogleApi, terms: string[], now = new Date()): Promise<CalendarHit[]> {
  const timeMin = new Date(now.getTime() - 42 * 86_400_000).toISOString()
  const timeMax = new Date(now.getTime() + 92 * 86_400_000).toISOString()
  const found = new Map<string, CalendarHit>()
  for (const q of terms.filter(t => t.trim().length > 2).slice(0, 5)) {
    const page = await api<{ items?: CalendarEvent[] }>('/calendar/v3/calendars/primary/events', {
      q, timeMin, timeMax, singleEvents: true, orderBy: 'startTime', maxResults: 50
    })
    for (const e of page.items ?? []) {
      if (e.status === 'cancelled' || !e.start?.dateTime || found.has(e.id)) continue
      found.set(e.id, {
        id: e.id,
        summary: e.summary ?? '(no title)',
        start: e.start.dateTime,
        end: e.end?.dateTime ?? null,
        attendees: (e.attendees ?? []).filter(a => !a.self && !a.resource).map(a => a.displayName || a.email || '').filter(Boolean),
        url: e.htmlLink ?? null
      })
    }
  }
  const t = now.getTime()
  return [...found.values()].sort((a, b) => Math.abs(new Date(a.start).getTime() - t) - Math.abs(new Date(b.start).getTime() - t))
}

// ── Notion AI meeting notes ────────────────────────────────────────────────

/** Notion lists AI meeting notes only from this version of its API. */
export const MEETING_NOTES_VERSION = '2026-03-11'

export interface MeetingNoteHit {
  id: string
  title: string
  at: string
  ready: boolean
  /** True when the title has one of the prospect's names. */
  matched: boolean
}

const plain = (rich: any): string => Array.isArray(rich) ? rich.map((r: any) => r?.plain_text ?? r?.text?.content ?? '').join('') : ''

function toHit(b: any, matched: boolean): MeetingNoteHit {
  const m = b.meeting_notes ?? {}
  return {
    id: String(b.id),
    title: plain(m.title).trim() || 'Meeting notes',
    at: String(m.calendar_event?.start_time ?? m.recording?.start_time ?? b.created_time ?? ''),
    ready: m.status === 'notes_ready',
    matched
  }
}

/**
 * AI meeting notes the Notion connection can see: first those whose title has
 * one of the prospect's names, then the most recent others, so a note titled
 * only "Consultation" can still be picked.
 */
export async function findMeetingNotes(api: NotionApi, terms: string[]): Promise<MeetingNoteHit[]> {
  const words = [...new Set(terms.flatMap(t => [t, ...t.split(/\s+/)]).map(t => t.replace(/[^\p{L}\p{N}&' .-]/gu, '').trim()).filter(t => t.length > 2 && !/^(llc|inc|ltd|corp|co|the|and)\.?$/i.test(t)))].slice(0, 20)
  const query = (body: Record<string, unknown>) => api<{ results?: any[] }>('POST', '/v1/blocks/meeting_notes/query', body, MEETING_NOTES_VERSION)
  const sort = [{ property: 'created_time', direction: 'descending' }]
  let named: any[] = []
  let recent: any[]
  try {
    if (words.length) {
      named = (await query({
        filter: { operator: 'or', filters: words.map(w => ({ property: 'title', filter: { operator: 'string_contains', value: { type: 'exact', value: w } } })) },
        sort,
        limit: 20
      })).results ?? []
    }
    recent = (await query({ sort, limit: 15 })).results ?? []
  }
  catch (e: any) {
    if (/meeting notes|validation/i.test(String(e?.statusMessage ?? e?.message ?? ''))) {
      throw fail(409, 'Notion would not list AI meeting notes for this connection. Paste the notes instead.')
    }
    throw e
  }
  const seen = new Set<string>()
  const out: MeetingNoteHit[] = []
  for (const [list, matched] of [[named, true], [recent, false]] as const) {
    for (const b of list) {
      if (b?.in_trash || seen.has(b.id)) continue
      seen.add(b.id)
      out.push(toHit(b, matched))
    }
  }
  return out
}

/** One block as a line of text, with list marks and heading marks. */
function blockLine(b: any): string {
  const v = b[b.type] ?? {}
  const t = plain(v.rich_text).trim()
  switch (b.type) {
    case 'heading_1': return `# ${t}`
    case 'heading_2': return `## ${t}`
    case 'heading_3': return `### ${t}`
    case 'bulleted_list_item': return `- ${t}`
    case 'numbered_list_item': return `1. ${t}`
    case 'to_do': return `[${v.checked ? 'x' : ' '}] ${t}`
    case 'quote': return `> ${t}`
    default: return t
  }
}

/** A block's children as text, nested children indented, up to `max` characters. */
export async function blocksText(api: NotionApi, id: string, max: number, depth = 0): Promise<string> {
  const lines: string[] = []
  let size = 0
  let cursor: string | undefined
  do {
    const page = await api<{ results: any[], has_more: boolean, next_cursor: string | null }>('GET', `/v1/blocks/${id}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`, undefined, MEETING_NOTES_VERSION)
    for (const b of page.results ?? []) {
      const line = blockLine(b)
      if (line) {
        lines.push('  '.repeat(depth) + line)
        size += line.length
      }
      if (b.has_children && depth < 3 && size < max) {
        const inner = await blocksText(api, b.id, max - size, depth + 1)
        if (inner) {
          lines.push(inner)
          size += inner.length
        }
      }
      if (size >= max) break
    }
    cursor = page.has_more && page.next_cursor && size < max ? page.next_cursor : undefined
  } while (cursor)
  return lines.join('\n').slice(0, max)
}

/** A meeting note's summary, his own notes, and as much of the transcript as fits. */
export async function meetingNoteText(api: NotionApi, id: string) {
  const b = await api<any>('GET', `/v1/blocks/${id}`, undefined, MEETING_NOTES_VERSION)
  if (b?.type !== 'meeting_notes') throw fail(404, 'That is not an AI meeting note.')
  const hit = toHit(b, true)
  const c = b.meeting_notes?.children ?? {}
  const part = async (label: string, blockId: string | undefined, max: number) => {
    if (!blockId) return ''
    try {
      const t = (await blocksText(api, blockId, max)).trim()
      return t ? `## ${label}\n${t}` : ''
    }
    catch {
      return ''
    }
  }
  const text = [
    `Meeting: ${hit.title}`,
    hit.at ? `When: ${hit.at}` : '',
    await part('AI summary', c.summary_block_id, 20000),
    await part('Notes', c.notes_block_id, 20000),
    await part('Transcript', c.transcript_block_id, 50000)
  ].filter(Boolean).join('\n\n')
  if (text.split('\n\n').length <= 2) throw fail(409, hit.ready ? 'Notion gave back an empty note. Paste the notes instead.' : 'Notion has not finished this note yet. Try again in a few minutes.')
  return { ...hit, text }
}

// ── The intake form setting ────────────────────────────────────────────────

export interface IntakeFormSetting { formId: string, title: string, dismissed: string[] }

export async function loadIntakeForm(db: Parameters<typeof getSetting>[0]): Promise<IntakeFormSetting | null> {
  const s = await getSetting<IntakeFormSetting>(db, 'intake_form')
  return s?.formId ? { ...s, dismissed: s.dismissed ?? [] } : null
}
export async function saveIntakeForm(db: Parameters<typeof putSetting>[0], s: IntakeFormSetting | null) {
  if (s) await putSetting(db, 'intake_form', s)
  else await deleteSetting(db, 'intake_form')
}
