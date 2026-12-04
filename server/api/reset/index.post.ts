import { z } from 'zod'

const Body = z.object({
  phrase: z.string(),
  backedUp: z.literal(true),
  bankFeedStartsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable()
})

let running = false

/** Deletes the practice and money records, keeping settings and connections. Only the owner may, and only after typing the phrase. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'settings')
  if (user.role !== 'owner') throw createError({ statusCode: 403, statusMessage: 'Only the owner can start fresh.' })
  const body = await readValidatedBody(event, Body.parse)
  if (body.phrase.trim() !== RESET_PHRASE) throw createError({ statusCode: 400, statusMessage: `Type ${RESET_PHRASE} to confirm.` })
  if (running) throw createError({ statusCode: 409, statusMessage: 'A reset is already running' })
  running = true
  try {
    return await useDb().transaction(async (tx) => {
      const result = await startFresh(tx, { bankFeedStartsOn: body.bankFeedStartsOn })
      await audit(event, { action: 'data.reset', entity: 'app', after: { deleted: result.deleted, carried: result.carried, bankFeedStartsOn: body.bankFeedStartsOn } }, tx)
      return result
    })
  }
  finally {
    running = false
  }
})
