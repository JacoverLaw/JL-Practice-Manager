import { JournalEntryInput } from '#shared/accounting'

/** Records a journal entry typed in by hand. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const input = await readValidatedBody(event, JournalEntryInput.parse)
  return await useDb().transaction(async (tx) => {
    const id = await postManualEntry(tx, input, user.id)
    await audit(event, { action: 'journal.entry', entity: 'journal_entry', entityId: id, after: input }, tx)
    return { id }
  })
})
