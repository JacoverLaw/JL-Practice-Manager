import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { matterContacts, matterStatuses, matterTags, matters } from '../../db/schema'
import { MatterUpdateInput } from '#shared/practice'

const Params = z.object({ id: z.string().uuid() })

/** Updates any subset of a matter's fields. Tags and parties, when sent, replace the current set. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, MatterUpdateInput.parse)
  const db = useDb()

  const { tagIds, parties, ...fields } = input
  await assertContactsExist(db, [...(fields.clientId ? [fields.clientId] : []), ...(parties ?? []).map(p => p.contactId)])

  let statusMoved = false
  const saved = await db.transaction(async (tx) => {
    const [before] = await tx.select().from(matters).where(eq(matters.id, id)).for('update').limit(1)
    if (!before) throw createError({ statusCode: 404, statusMessage: 'Matter not found' })

    const set: Partial<typeof matters.$inferInsert> = { ...fields, updatedAt: new Date() }
    if (fields.statusId && fields.statusId !== before.statusId) {
      const [status] = await tx.select().from(matterStatuses).where(eq(matterStatuses.id, fields.statusId)).limit(1)
      if (!status) throw createError({ statusCode: 400, statusMessage: 'Unknown status' })
      const [was] = await tx.select().from(matterStatuses).where(eq(matterStatuses.id, before.statusId)).limit(1)
      statusMoved = !!was && was.isClosed !== status.isClosed
      // Moving into a closed status stamps the closing date; reopening clears it.
      if (fields.closedOn === undefined) {
        set.closedOn = status.isClosed ? (before.closedOn ?? new Date().toISOString().slice(0, 10)) : null
      }
    }

    const [after] = await tx.update(matters).set(set).where(eq(matters.id, id)).returning()

    if (tagIds) {
      await tx.delete(matterTags).where(eq(matterTags.matterId, id))
      if (tagIds.length) await tx.insert(matterTags).values(tagIds.map(tagId => ({ matterId: id, tagId }))).onConflictDoNothing()
    }
    if (parties) {
      await tx.delete(matterContacts).where(eq(matterContacts.matterId, id))
      if (parties.length) await tx.insert(matterContacts).values(parties.map(p => ({ matterId: id, ...p }))).onConflictDoNothing()
    }

    await audit(event, {
      action: 'matter.updated',
      entity: 'matter',
      entityId: id,
      before,
      after: { ...after, ...(tagIds ? { tagIds } : {}), ...(parties ? { parties } : {}) }
    }, tx)
    return after!
  })

  // Opening or closing the matter marks its Client Hub page Active or Inactive.
  // Notion being away never stops the change in the app.
  if (statusMoved && saved.notionPageId) {
    await followMatterStatus(db, id).catch((e: any) => console.warn(`Notion status not updated for matter ${saved.number}: ${e?.statusMessage || e?.message}`))
  }
  return saved
})
