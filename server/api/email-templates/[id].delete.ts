import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { emailTemplates } from '../../db/schema'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  return await useDb().transaction(async (tx) => {
    const [before] = await tx.delete(emailTemplates).where(eq(emailTemplates.id, id)).returning()
    if (!before) throw createError({ statusCode: 404, statusMessage: 'Template not found' })
    await audit(event, { action: 'email_template.deleted', entity: 'email_template', entityId: id, before }, tx)
    return { ok: true }
  })
})
