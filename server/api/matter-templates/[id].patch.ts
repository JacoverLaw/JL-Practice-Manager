import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { matterTemplates } from '../../db/schema'
import { MatterTemplateInput } from '#shared/practice'

const Params = z.object({ id: z.string().uuid() })
const Body = z.object({ template: MatterTemplateInput.optional(), archived: z.boolean().optional() })

/** Edits a package or archives it. Matters already opened from it are not changed. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const body = await readValidatedBody(event, Body.parse)

  return await useDb().transaction(async (tx) => {
    const [before] = await tx.select().from(matterTemplates).where(eq(matterTemplates.id, id)).for('update').limit(1)
    if (!before) throw createError({ statusCode: 404, statusMessage: 'Package not found' })
    const [after] = await tx.update(matterTemplates).set({
      ...(body.template ? templateValues(body.template) : {}),
      ...(body.archived === undefined ? {} : { archived: body.archived }),
      updatedAt: new Date()
    }).where(eq(matterTemplates.id, id)).returning()
    await audit(event, { action: 'matter_template.updated', entity: 'matter_template', entityId: id, before, after }, tx)
    return after!
  })
})
