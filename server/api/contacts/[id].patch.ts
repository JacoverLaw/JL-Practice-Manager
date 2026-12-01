import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { contacts } from '../../db/schema'
import { ContactInput, contactDisplayName } from '#shared/practice'

const Params = z.object({ id: z.string().uuid() })
const Body = z.object({ contact: ContactInput.optional(), archived: z.boolean().optional() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const body = await readValidatedBody(event, Body.parse)
  const db = useDb()

  if (body.contact?.companyId === id) {
    throw createError({ statusCode: 400, statusMessage: 'A contact cannot be its own company' })
  }
  if (body.contact?.companyId) await assertContactsExist(db, [body.contact.companyId])

  return await db.transaction(async (tx) => {
    const [before] = await tx.select().from(contacts).where(eq(contacts.id, id)).for('update').limit(1)
    if (!before) throw createError({ statusCode: 404, statusMessage: 'Contact not found' })

    const [after] = await tx.update(contacts).set({
      ...(body.contact ? { ...body.contact, displayName: contactDisplayName(body.contact) } : {}),
      ...(body.archived === undefined ? {} : { archived: body.archived }),
      updatedAt: new Date()
    }).where(eq(contacts.id, id)).returning()

    await audit(event, { action: 'contact.updated', entity: 'contact', entityId: id, before, after }, tx)
    return after!
  })
})
