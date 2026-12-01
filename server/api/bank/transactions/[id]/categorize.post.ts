import { z } from 'zod'
import { BankCategorizeInput } from '#shared/bank'

const Params = z.object({ id: z.string().uuid() })

/** Enters a bank line in the books under the chosen account or accounts. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, BankCategorizeInput.parse)
  return await useDb().transaction(async (tx) => {
    const row = await categorize(tx, id, input, user.id)
    await audit(event, { action: 'bank.categorized', entity: 'bank_transaction', entityId: id, after: { ...input, journalEntryId: row.journalEntryId } }, tx)
    return row
  })
})
