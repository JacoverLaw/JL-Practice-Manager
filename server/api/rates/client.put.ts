import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { contacts } from '../../db/schema'

const Body = z.object({
  clientId: z.string().uuid(),
  /** Null goes back to the standard rate. */
  cents: z.number().int().min(0).max(100_000_000).nullable()
})

export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const { clientId, cents } = await readValidatedBody(event, Body.parse)
  return await useDb().transaction(async (tx) => {
    const [before] = await tx.select().from(contacts).where(eq(contacts.id, clientId)).for('update').limit(1)
    if (!before) throw createError({ statusCode: 404, statusMessage: 'Client not found' })
    const [after] = await tx.update(contacts).set({ hourlyRateCents: cents, updatedAt: new Date() }).where(eq(contacts.id, clientId)).returning()
    await audit(event, { action: 'contact.updated', entity: 'contact', entityId: clientId, before, after }, tx)
    return { cents: after!.hourlyRateCents }
  })
})
