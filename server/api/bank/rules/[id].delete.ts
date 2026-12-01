import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { bankRules } from '../../../db/schema'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  return await useDb().transaction(async (tx) => {
    const [row] = await tx.delete(bankRules).where(eq(bankRules.id, id)).returning()
    if (!row) throw createError({ statusCode: 404, statusMessage: 'Rule not found' })
    await audit(event, { action: 'bank.rule_removed', entity: 'bank_rule', entityId: id, before: row }, tx)
    await applyRules(tx)
    return { ok: true }
  })
})
