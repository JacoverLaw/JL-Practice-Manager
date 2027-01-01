import { z } from 'zod'
import { letterValues } from '#shared/intakeLetters'

const Params = z.object({ id: z.string().uuid() })

/**
 * The engagement letter: the fields filled in from the prospect, the
 * templates, the letter if one was made, and its signed copy if Google
 * eSignature has saved one in the prospect's folder yet.
 */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const { intake, contact, person } = await loadIntake(db, id)
  const s = await loadLetterSettings(db)
  // With no rate agreed on the intake, the letter quotes the one the client would be billed at.
  const quoted = await matterRate(db, { billingMode: intake.billingMode ?? 'hourly', hourlyRateCents: intake.hourlyRateCents, clientId: contact.id })
  const { secrets } = await loadGoogle(db)
  const canWrite = googleHasDrive(secrets)
  let found: { id: string, name: string, url: string } | null = null
  let lookError: string | null = null
  if (canWrite && intake.driveFolderId && intake.letterDocId && !intake.letterSignedAt) {
    try {
      const f = await findSignedCopy(googleApi(db), intake.driveFolderId, { name: intake.letterDocName, madeAt: intake.letterMadeAt })
      found = f ? { id: f.id, name: f.name, url: fileUrl(f.id) } : null
    }
    catch (e: any) {
      lookError = e?.statusMessage ?? 'Drive could not be read.'
    }
  }
  return {
    canWrite,
    values: letterValues({ ...intake, hourlyRateCents: quoted.cents }, contact, person),
    templates: s.templates,
    letter: intake.letterDocId ? { id: intake.letterDocId, name: intake.letterDocName, url: docUrl(intake.letterDocId), madeAt: intake.letterMadeAt } : null,
    folderUrl: intake.driveFolderId ? folderUrl(intake.driveFolderId) : null,
    signed: intake.signedFileId ? { id: intake.signedFileId, name: intake.signedFileName, url: fileUrl(intake.signedFileId) } : null,
    found,
    lookError
  }
})
