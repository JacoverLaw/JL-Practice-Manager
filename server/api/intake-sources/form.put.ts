import { IntakeFormInput, formIdFromLink } from '#shared/intakeSources'

/** Connects the Google Form prospects fill in, checking it can be read, or disconnects it. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { link } = await readValidatedBody(event, IntakeFormInput.parse)
  const db = useDb()
  if (!link) {
    await saveIntakeForm(db, null)
    await audit(event, { action: 'intake.form_removed', entity: 'setting', entityId: 'intake_form' })
    return { form: null }
  }
  const formId = formIdFromLink(link)
  if (!formId) throw createError({ statusCode: 400, statusMessage: 'Paste the form\'s edit link, the one that ends in /edit.' })
  if (/\/forms\/d\/e\//.test(link)) throw createError({ statusCode: 400, statusMessage: 'That is the link you send people. Open the form in Google Forms and copy the address of the editing page instead.' })
  const { secrets } = await loadGoogle(db)
  if (!googleHasDrive(secrets)) throw createError({ statusCode: 409, statusMessage: 'Reading the form needs Google connected with Drive ticked. Connect again under Settings, Integrations.' })
  const { info } = await readForm(googleApi(db), formId)
  const before = await loadIntakeForm(db)
  await saveIntakeForm(db, { formId: info.id, title: info.title, dismissed: before?.formId === info.id ? before.dismissed : [] })
  await audit(event, { action: 'intake.form_set', entity: 'setting', entityId: 'intake_form', after: { formId: info.id, title: info.title } })
  return { form: info }
})
