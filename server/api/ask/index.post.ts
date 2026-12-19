import { z } from 'zod'
import { ASK_HISTORY_MAX, ASK_QUESTION_MAX } from '#shared/ask'

const Body = z.object({
  question: z.string().trim().min(3, 'Type a question').max(ASK_QUESTION_MAX, 'Keep the question under 1,000 characters'),
  history: z.array(z.object({ question: z.string().max(ASK_QUESTION_MAX), answer: z.string().max(8000) })).max(50).default([])
})

/**
 * Answers a plain-English question about the books. Claude reads the data
 * through read-only views, as a database login limited to what the asker's
 * role may see. Nothing is changed.
 */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'reports')
  const { question, history } = await readValidatedBody(event, Body.parse)
  const db = useDb()
  const { apiKey } = await loadScanner(db)
  if (!apiKey) throw createError({ statusCode: 409, statusMessage: 'Ask your books needs an Anthropic API key, added under Settings, Integrations.' })
  if (tooManyAttempts(`ask:${user.id}`, 40, 3600_000)) throw createError({ statusCode: 429, statusMessage: 'That is a lot of questions for one hour. Try again a little later.' })
  const url = process.env.DATABASE_URL || useRuntimeConfig().databaseUrl
  await audit(event, { action: 'ask.question', entity: 'ask', after: { question } })
  return await askBooks({
    question,
    history: history.slice(-ASK_HISTORY_MAX),
    role: user.role,
    reader: askReader(user.role, url),
    model: claudeAskModel(apiKey)
  })
})
