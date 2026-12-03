import { CaptureRunInput } from '#shared/timeCapture'

/** Reads sent mail and calendar for the days asked for, now, and drafts time from them. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  if (tooManyAttempts(`time-capture:${user.id}`, 20, 60_000)) throw createError({ statusCode: 429, statusMessage: 'Too many checks in a minute. Wait a moment.' })
  const range = await readValidatedBody(event, CaptureRunInput.parse)
  const db = useDb()
  const { row, secrets, options } = await loadGoogle(db)
  if (!secrets?.refreshToken) throw createError({ statusCode: 409, statusMessage: 'Connect Gmail and Calendar first, in Settings, Integrations.' })
  if (!options.gmail && !options.calendar) throw createError({ statusCode: 409, statusMessage: 'Both Gmail and Calendar are turned off in Settings, Integrations.' })
  const result = await captureDays(db, googleApi(db), range, { account: row?.accountLabel ?? null, options })
  return { ...result, ...await listDrafts(db, range) }
})
