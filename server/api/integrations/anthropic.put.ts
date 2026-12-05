import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'

const Body = z.object({ apiKey: z.string().trim().min(20, 'Paste the whole key').max(400) })

/** Saves the Anthropic API key used to scan receipts, after checking Anthropic accepts it. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { apiKey } = await readValidatedBody(event, Body.parse)
  try {
    await new Anthropic({ apiKey, maxRetries: 1, timeout: 20_000 }).models.retrieve('claude-opus-5-5')
  }
  catch (e) {
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw createError({ statusCode: 400, statusMessage: 'Anthropic turned that key down. Check you copied all of it.' })
    if (e instanceof Anthropic.NotFoundError) throw createError({ statusCode: 400, statusMessage: 'That key works, but its account cannot use Claude Opus 5.5.' })
    throw createError({ statusCode: 502, statusMessage: 'Could not reach Anthropic to check the key. Try again.' })
  }
  await saveScannerKey(useDb(), apiKey)
  await audit(event, { action: 'integration.saved', entity: 'integration', entityId: 'anthropic', after: { newSecret: true } })
  return { ok: true }
})
