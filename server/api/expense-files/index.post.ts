import { eq } from 'drizzle-orm'
import { expenses } from '../../db/schema'

/**
 * Keeps a receipt or vendor invoice (PDF or photo). Sent as a form upload
 * with the file under "file", and "expenseId" when the expense already exists.
 */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const parts = await readMultipartFormData(event)
  const file = parts?.find(p => p.name === 'file' && p.filename)
  if (!file) throw createError({ statusCode: 400, statusMessage: 'Choose a file to attach.' })
  const expenseId = parts?.find(p => p.name === 'expenseId')?.data.toString('utf8').trim() || null
  const db = useDb()
  if (expenseId) {
    const [found] = /^[0-9a-f-]{36}$/i.test(expenseId) ? await db.select({ id: expenses.id }).from(expenses).where(eq(expenses.id, expenseId)).limit(1) : []
    if (!found) throw createError({ statusCode: 404, statusMessage: 'Expense not found' })
  }
  const row = await storeExpenseFile(db, { fileName: file.filename!, data: file.data, expenseId }, user.id)
  if (expenseId) await audit(event, { action: 'expense.file_attached', entity: 'expense', entityId: expenseId, after: row })
  return row
})
