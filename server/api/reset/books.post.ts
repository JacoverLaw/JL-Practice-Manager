import { z } from 'zod'

const Body = z.object({ phrase: z.string(), backedUp: z.literal(true) })

/** Deletes books entries and bank lines dated before the books here begin. Only the owner may, and only after typing the phrase. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'settings')
  if (user.role !== 'owner') throw createError({ statusCode: 403, statusMessage: 'Only the owner can clear the 2026 books.' })
  const body = await readValidatedBody(event, Body.parse)
  if (body.phrase.trim() !== BOOKS_RESET_PHRASE) throw createError({ statusCode: 400, statusMessage: `Type ${BOOKS_RESET_PHRASE} to confirm.` })
  return await useDb().transaction(async (tx) => {
    const result = await clearOldBooks(tx)
    await audit(event, { action: 'data.books_reset', entity: 'app', after: result }, tx)
    return result
  })
})
