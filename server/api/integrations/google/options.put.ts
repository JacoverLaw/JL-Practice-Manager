import { CaptureOptions } from '#shared/timeCapture'

/** What to read when capturing time, and whom to skip. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const body = await readValidatedBody(event, CaptureOptions.parse)
  const options = { ...body, skip: [...new Set(body.skip.filter(Boolean))].sort() }
  await saveCaptureOptions(useDb(), options)
  await audit(event, { action: 'time_capture.options_saved', entity: 'integration', entityId: 'google', after: options })
  return options
})
