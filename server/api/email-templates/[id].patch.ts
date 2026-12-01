import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { EmailTemplateInput } from '#shared/invoiceSettings'
import { emailTemplates } from '../../db/schema'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const body = await readValidatedBody(event, EmailTemplateInput.parse)
  return await useDb().transaction(async (tx) => {
    const [before] = await tx.select().from(emailTemplates).where(eq(emailTemplates.id, id)).for('update').limit(1)
    if (!before) throw createError({ statusCode: 404, statusMessage: 'Template not found' })
    if (body.isDefault) await clearDefault(tx, body.kind)
    const [row] = await tx.update(emailTemplates).set({ ...body, updatedAt: new Date() }).where(eq(emailTemplates.id, id)).returning()
    await audit(event, { action: 'email_template.updated', entity: 'email_template', entityId: id, before, after: row }, tx)
    return row!
  })
})
