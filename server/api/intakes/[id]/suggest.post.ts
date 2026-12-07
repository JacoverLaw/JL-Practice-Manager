import { z } from 'zod'
import { IntakeSuggestInput, SUGGEST_FIELDS } from '#shared/intakeSources'
import { isOpenStage } from '#shared/intake'

const Params = z.object({ id: z.string().uuid() })

/**
 * Reads the consult's meeting note (or pasted notes) with Claude and returns
 * suggested changes to the intake. Nothing is saved: the user ticks the ones
 * to keep and the page saves them.
 */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, IntakeSuggestInput.parse)
  if (tooManyAttempts(`intake-read:${user.id}`, 30, 3600_000)) throw createError({ statusCode: 429, statusMessage: 'Many reads in the last hour. Try again later.' })
  const db = useDb()
  const { intake, contact, person } = await loadIntake(db, id)
  if (!isOpenStage(intake.stage)) throw createError({ statusCode: 409, statusMessage: 'This prospect is closed. Reopen it to make changes.' })
  const reader = await intakeReader(db)

  let notes = input.text ?? ''
  let note: { id: string, title: string, at: string } | null = null
  if (input.meetingNoteId) {
    const n = await loadNotion(db)
    if (!n.token) throw createError({ statusCode: 409, statusMessage: 'Notion is not connected. Paste the notes instead.' })
    const read = await meetingNoteText(notionApi(n.token), input.meetingNoteId)
    notes = read.text
    note = { id: read.id, title: read.title, at: read.at }
  }

  const dollars = (c: number | null) => c == null ? null : c / 100
  const current = {
    prospect: contact.displayName,
    contactPerson: person?.displayName ?? null,
    title: intake.title,
    description: intake.description,
    marks: intake.marks,
    goodsServices: intake.goodsServices,
    deadline: intake.deadline,
    referredBy: intake.referredBy,
    billingMode: intake.billingMode,
    hourlyRate: dollars(intake.hourlyRateCents),
    flatFee: dollars(intake.flatFeeCents),
    otherParties: intake.otherParties
  }
  const s = await reader.suggest(current, notes)

  // Drop anything that would change nothing, and names already on file.
  const same = (a: unknown, b: unknown) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase()
  const changes = s.changes
    .filter(c => c.field in SUGGEST_FIELDS && c.value.trim() && !same(c.value, (current as Record<string, unknown>)[c.field]))
    .filter(c => c.field !== 'billingMode' || ['hourly', 'flat_fee', 'mixed'].includes(c.value.trim()))
    .filter(c => !['hourlyRate', 'flatFee'].includes(c.field) || /^\$?\s*[\d,]+(\.\d{1,2})?$/.test(c.value.trim()))
    .map(c => ({ field: c.field, value: c.value.trim().slice(0, c.field === 'description' ? 20000 : 5000), why: c.why.slice(0, 300) }))
    .filter((c, i, all) => all.findIndex(x => x.field === c.field) === i)
  const known = new Set([contact.displayName, person?.displayName, ...intake.otherParties.map(p => p.name)].filter(Boolean).map(n => n!.trim().toLowerCase()))
  const newParties = s.newParties
    .filter(p => p.name.trim() && !known.has(p.name.trim().toLowerCase()))
    .slice(0, 30)
    .map(p => ({ name: p.name.trim().slice(0, 200), role: p.role.trim().slice(0, 80) || 'Other', why: p.why.slice(0, 300) }))
  return {
    note,
    summary: s.summary.trim().slice(0, 5000),
    changes,
    newParties,
    followUps: s.followUps.map(f => f.trim().slice(0, 300)).filter(Boolean).slice(0, 5)
  }
})
