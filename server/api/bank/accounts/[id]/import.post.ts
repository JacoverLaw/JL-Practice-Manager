import { z } from 'zod'
import { BankImportInput } from '#shared/bank'

const Params = z.object({ id: z.string().uuid() })

/** Reads a file downloaded from the bank; with `preview`, reports what it holds without saving. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, BankImportInput.parse)
  return await useDb().transaction(async (tx) => {
    const result = await importBankFile(tx, id, input, user.id)
    if (result.saved) {
      await audit(event, { action: 'bank.imported', entity: 'bank_account', entityId: id, after: { fileName: input.fileName, rowsRead: result.rowsRead, added: result.added, duplicates: result.duplicates } }, tx)
    }
    return result
  })
})
