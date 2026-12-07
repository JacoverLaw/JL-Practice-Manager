import { inArray } from 'drizzle-orm'
import { intakes } from '../../db/schema'
import type { IntakeFormState } from '#shared/intakeSources'

/**
 * The connected Google Form and its responses not yet made into a prospect or
 * dismissed. Read on demand when the Intake page opens; nothing runs in the background.
 */
export default defineEventHandler(async (event): Promise<IntakeFormState> => {
  await requireArea(event, 'practice')
  const db = useDb()
  const { secrets } = await loadGoogle(db)
  const setting = await loadIntakeForm(db)
  const canRead = googleHasDrive(secrets)
  if (!setting) return { form: null, canRead, responses: [], error: null }
  const form = { id: setting.formId, title: setting.title, url: `https://docs.google.com/forms/d/${setting.formId}/edit#responses` }
  if (!canRead) return { form, canRead, responses: [], error: 'Reading the form needs Google connected with Drive ticked.' }
  try {
    const { responses } = await formResponses(googleApi(db), setting.formId)
    const ids = responses.map(r => r.id)
    const used = ids.length ? await db.select({ id: intakes.formResponseId }).from(intakes).where(inArray(intakes.formResponseId, ids)) : []
    const skip = new Set([...used.map(u => u.id), ...setting.dismissed])
    return { form, canRead, responses: responses.filter(r => !skip.has(r.id)), error: null }
  }
  catch (e: any) {
    return { form, canRead, responses: [], error: e?.statusMessage ?? 'The form could not be read.' }
  }
})
