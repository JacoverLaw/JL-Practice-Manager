import { CaptureAcceptInput } from '#shared/timeCapture'

/** Turns a reviewed draft into a time entry, or adds it to one already logged that day. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const input = await readValidatedBody(event, CaptureAcceptInput.parse)
  return await useDb().transaction(async (tx) => {
    const { entry, before, learned } = await acceptDraft(tx, user.id, input)
    await audit(event, before
      ? { action: 'time_entry.updated', entity: 'time_entry', entityId: entry.id, before, after: { ...entry, capturedFrom: input.itemIds.length } }
      : { action: 'time_entry.created', entity: 'time_entry', entityId: entry.id, after: { ...entry, capturedFrom: input.itemIds.length } }, tx)
    return { entry, learned }
  })
})
