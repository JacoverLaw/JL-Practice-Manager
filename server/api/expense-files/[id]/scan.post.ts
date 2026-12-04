import { z } from 'zod'

const Params = z.object({ id: z.string().uuid() })

/** Reads a kept receipt or invoice with Claude and returns values to fill the expense form with. Nothing is saved. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const { apiKey } = await loadScanner(db)
  if (!apiKey) throw createError({ statusCode: 409, statusMessage: 'Scanning is not set up. Add an Anthropic API key under Settings, Integrations.' })
  if (tooManyAttempts(`scan:${id}`, 10, 3600_000)) throw createError({ statusCode: 429, statusMessage: 'This file has been scanned many times in the last hour.' })
  return await scanExpenseFile(db, id, claudeReader(apiKey))
})
