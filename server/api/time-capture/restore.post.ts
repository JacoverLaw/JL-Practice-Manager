import { inArray, and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { captureItems } from '../../db/schema'

/** Brings dismissed items back for review (the undo after dismissing). */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { itemIds } = await readValidatedBody(event, z.object({ itemIds: z.array(z.string().uuid()).min(1).max(500) }).parse)
  const rows = await useDb().update(captureItems).set({ status: 'pending', updatedAt: new Date() })
    .where(and(inArray(captureItems.id, itemIds), eq(captureItems.status, 'dismissed'))).returning({ id: captureItems.id })
  return { restored: rows.length }
})
