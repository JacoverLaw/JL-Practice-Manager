import { z } from 'zod'

const Body = z.object({ cents: z.number().int().min(1, 'Enter your standard hourly rate').max(100_000_000) })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { cents } = await readValidatedBody(event, Body.parse)
  return await useDb().transaction(async (tx) => {
    const before = await standardRateCents(tx)
    await putSetting(tx, STANDARD_RATE, { cents })
    await audit(event, { action: 'settings.standard_rate', entity: 'setting', entityId: STANDARD_RATE, before: { cents: before }, after: { cents } }, tx)
    return { cents }
  })
})
