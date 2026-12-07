import { eq, sql } from 'drizzle-orm'
import { contacts } from '../../db/schema'
import { IntakeExtractInput, toPrefill } from '#shared/intakeSources'

/**
 * Reads an email, a form response or pasted text with Claude and returns the
 * New prospect form filled in. Nothing is saved: the user checks the form and
 * presses Add prospect.
 */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const input = await readValidatedBody(event, IntakeExtractInput.parse)
  if (tooManyAttempts(`intake-read:${user.id}`, 30, 3600_000)) throw createError({ statusCode: 429, statusMessage: 'Many reads in the last hour. Try again later.' })
  const db = useDb()
  const reader = await intakeReader(db)

  let kind: ExtractKind = 'text'
  let text = input.text ?? ''
  let label = 'pasted text'
  let fallbackSource: string | null = null
  if (input.gmailMessageId) {
    const m = await gmailText(googleApi(db), input.gmailMessageId)
    kind = 'email'
    text = m.text
    label = `email from ${m.from}`
    fallbackSource = 'Email'
  }
  else if (input.formResponseId) {
    const form = await loadIntakeForm(db)
    if (!form) throw createError({ statusCode: 409, statusMessage: 'No intake form is connected.' })
    const { form: info, responses } = await formResponses(googleApi(db), form.formId)
    const r = responses.find(x => x.id === input.formResponseId)
    if (!r) throw createError({ statusCode: 404, statusMessage: 'That response is no longer on the form.' })
    kind = 'form'
    text = responseText(info, r)
    label = `${info.title} response`
    fallbackSource = 'Website'
  }

  const x = await reader.extract(kind, text)
  // Someone already on file: by email first, then by the exact company or person name.
  let match: { id: string, displayName: string } | null = null
  if (x.email?.includes('@')) {
    const [c] = await db.select({ id: contacts.id, displayName: contacts.displayName, companyId: contacts.companyId })
      .from(contacts).where(sql`lower(${contacts.email}) = ${x.email.trim().toLowerCase()}`).limit(1)
    if (c?.companyId && x.type === 'company') {
      const [co] = await db.select({ id: contacts.id, displayName: contacts.displayName }).from(contacts).where(eq(contacts.id, c.companyId)).limit(1)
      match = co ?? null
    }
    else if (c) match = { id: c.id, displayName: c.displayName }
  }
  const name = x.type === 'company' ? x.companyName : [x.firstName, x.lastName].filter(Boolean).join(' ')
  if (!match && name?.trim()) {
    const [c] = await db.select({ id: contacts.id, displayName: contacts.displayName })
      .from(contacts).where(sql`lower(${contacts.displayName}) = ${name.trim().toLowerCase()}`).limit(1)
    match = c ?? null
  }
  return {
    notAnInquiry: !x.isInquiry,
    label,
    prefill: toPrefill(x, match, fallbackSource),
    gmailMessageId: input.gmailMessageId ?? null,
    formResponseId: input.formResponseId ?? null
  }
})
