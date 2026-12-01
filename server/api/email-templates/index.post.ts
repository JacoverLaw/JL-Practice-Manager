import { EmailTemplateInput } from '#shared/invoiceSettings'
import { emailTemplates } from '../../db/schema'

export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const body = await readValidatedBody(event, EmailTemplateInput.parse)
  return await useDb().transaction(async (tx) => {
    if (body.isDefault) await clearDefault(tx, body.kind)
    const [row] = await tx.insert(emailTemplates).values(body).returning()
    await audit(event, { action: 'email_template.created', entity: 'email_template', entityId: row!.id, after: row }, tx)
    return row!
  })
})
