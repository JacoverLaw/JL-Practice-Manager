import { inArray, and, eq } from 'drizzle-orm'
import { captureItems } from '../../db/schema'
import { CaptureDismissInput } from '#shared/timeCapture'

/** Sets emails or meetings aside as not billable. Optionally skips an address or @domain from now on. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const input = await readValidatedBody(event, CaptureDismissInput.parse)
  const db = useDb()
  return await db.transaction(async (tx) => {
    const rows = await tx.update(captureItems).set({ status: 'dismissed', updatedAt: new Date() })
      .where(and(inArray(captureItems.id, input.itemIds), eq(captureItems.status, 'pending'))).returning({ id: captureItems.id })
    let skip: string[] | undefined
    if (input.skip) {
      const { options } = await loadGoogle(tx)
      skip = [...new Set([...options.skip, input.skip])].sort()
      await saveCaptureOptions(tx, { ...options, skip })
      await audit(event, { action: 'time_capture.skip_added', entity: 'integration', entityId: 'google', after: { skip: input.skip } }, tx)
    }
    return { dismissed: rows.length, skip }
  })
})
