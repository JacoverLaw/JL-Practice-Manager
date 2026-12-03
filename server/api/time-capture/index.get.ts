import { CaptureRunInput } from '#shared/timeCapture'

/** Draft time entries waiting for review between two days, and how the Google connection stands. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const range = await getValidatedQuery(event, CaptureRunInput.parse)
  const db = useDb()
  const { row, secrets, options } = await loadGoogle(db)
  return {
    connected: !!secrets?.refreshToken,
    account: row?.accountLabel ?? null,
    options: { gmail: options.gmail, calendar: options.calendar },
    ...await listDrafts(db, range)
  }
})
