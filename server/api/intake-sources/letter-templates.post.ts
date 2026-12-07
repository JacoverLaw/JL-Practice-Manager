import { TemplateAddInput, driveIdFromLink } from '#shared/intakeLetters'

/**
 * Adds an engagement letter template: a Google Doc that already has
 * {{fields}}, or a past letter that Claude turns into one (as a new Google Doc;
 * the past letter is not changed).
 */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const input = await readValidatedBody(event, TemplateAddInput.parse)
  const id = driveIdFromLink(input.link)
  if (!id) throw createError({ statusCode: 400, statusMessage: 'That does not look like a Google Drive or Google Docs link.' })
  const db = useDb()
  const { secrets } = await loadGoogle(db)
  if (!googleHasDrive(secrets)) throw createError({ statusCode: 409, statusMessage: 'Letters need Google connected with Drive ticked. Connect again under Settings, Integrations.' })
  if (input.fromPastLetter && tooManyAttempts(`intake-read:${user.id}`, 30, 3600_000)) throw createError({ statusCode: 429, statusMessage: 'Many reads in the last hour. Try again later.' })
  const api = googleApi(db)
  const t = input.fromPastLetter
    ? await templateFromLetter(db, api, await intakeReader(db), id, input.name)
    : await readTemplate(api, id)
  if (!t.fields.length) throw createError({ statusCode: 400, statusMessage: 'That document has no fields such as {{Client}} in it, so nothing would be filled in. Use "Make one from a past letter" instead.' })
  const s = await loadLetterSettings(db)
  const name = input.name?.trim() || t.name
  await saveLetterSettings(db, { ...s, templates: [...s.templates.filter(x => x.id !== t.id), { id: t.id, name }].slice(-30) })
  await audit(event, { action: 'intake.template_added', entity: 'setting', entityId: 'intake_letters', after: { id: t.id, name, fields: t.fields } })
  return { id: t.id, name, fields: t.fields, url: docUrl(t.id) }
})
