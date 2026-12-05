import { eq } from 'drizzle-orm'
import { bills, expenses } from '../../db/schema'

/**
 * Keeps a receipt or vendor invoice (PDF or photo). Sent as a form upload
 * with the file under "file", and "expenseId" (a matter cost) or "billId"
 * (a vendor expense) when it already exists.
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
  const billId = expenseId ? null : parts?.find(p => p.name === 'billId')?.data.toString('utf8').trim() || null
  if (billId) {
    await requireArea(event, 'accounting')
    const [found] = /^[0-9a-f-]{36}$/i.test(billId) ? await db.select({ id: bills.id }).from(bills).where(eq(bills.id, billId)).limit(1) : []
    if (!found) throw createError({ statusCode: 404, statusMessage: 'Expense not found' })
  }
  const row = await storeExpenseFile(db, { fileName: file.filename!, data: file.data, expenseId, billId }, user.id)
  if (expenseId || billId) await audit(event, { action: 'expense.file_attached', entity: expenseId ? 'expense' : 'bill', entityId: (expenseId ?? billId)!, after: row })
  return row
})
