import { z } from 'zod'

const Body = z.object({
  terms: z.array(z.string().trim().min(1).max(200)).min(1).max(50),
  selfContactIds: z.array(z.string().uuid()).max(200).default([])
})

export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const body = await readValidatedBody(event, Body.parse)
  const results = await searchConflicts(useDb(), body.terms, body.selfContactIds)
  return { results, matchCount: countMatches(results) }
})
