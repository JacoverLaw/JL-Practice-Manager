import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { contacts } from '../../../db/schema'

const Params = z.object({ id: z.string().uuid() })
const Body = z.object({ vendor1099: z.boolean() })

/** Marks a contact as a vendor who gets a 1099, or clears the mark. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { vendor1099 } = await readValidatedBody(event, Body.parse)
  return await useDb().transaction(async (tx) => {
    const [row] = await tx.update(contacts).set({ vendor1099, updatedAt: new Date() }).where(eq(contacts.id, id)).returning({ id: contacts.id, vendor1099: contacts.vendor1099 })
    if (!row) throw createError({ statusCode: 404, statusMessage: 'Contact not found' })
    await audit(event, { action: 'contact.vendor_1099', entity: 'contact', entityId: id, after: { vendor1099 } }, tx)
    return row
  })
})
