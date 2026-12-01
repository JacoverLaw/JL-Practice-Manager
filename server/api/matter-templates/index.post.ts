import { matterTemplates } from '../../db/schema'
import { MatterTemplateInput } from '#shared/practice'

export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const input = await readValidatedBody(event, MatterTemplateInput.parse)

  return await useDb().transaction(async (tx) => {
    const [row] = await tx.insert(matterTemplates).values(templateValues(input)).returning()
    await audit(event, { action: 'matter_template.created', entity: 'matter_template', entityId: row!.id, after: row }, tx)
    return row!
  })
})
