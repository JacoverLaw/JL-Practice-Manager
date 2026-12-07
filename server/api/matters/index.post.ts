import { eq } from 'drizzle-orm'
import { conflictChecks, matterStatuses, matterTemplates } from '../../db/schema'
import { MatterCreateInput } from '#shared/practice'

/**
 * Opens a matter. The matter, its parties and tags, the conflict check record
 * and the audit entry are written in one transaction: all of it or none of it.
 */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const input = await readValidatedBody(event, MatterCreateInput.parse)
  const db = useDb()

  const partyIds = input.parties.map(p => p.contactId)
  await assertContactsExist(db, [input.clientId, ...partyIds])
  const [status] = await db.select().from(matterStatuses).where(eq(matterStatuses.id, input.statusId)).limit(1)
  if (!status) throw createError({ statusCode: 400, statusMessage: 'Unknown status' })
  if (input.templateId) {
    const [template] = await db.select({ id: matterTemplates.id }).from(matterTemplates).where(eq(matterTemplates.id, input.templateId)).limit(1)
    if (!template) throw createError({ statusCode: 400, statusMessage: 'That package no longer exists' })
  }

  return await db.transaction(async (tx) => {
    // The search is re-run here so the stored record reflects the database at
    // the moment the matter opened, not whatever the browser showed earlier.
    const results = await searchConflicts(tx, input.conflict.terms, [input.clientId, ...partyIds])

    const matter = await insertMatter(tx, {
      title: input.title,
      clientId: input.clientId,
      statusId: input.statusId,
      practiceArea: input.practiceArea,
      description: input.description,
      clientReference: input.clientReference,
      billingMode: input.billingMode,
      hourlyRateCents: input.hourlyRateCents,
      flatFeeCents: input.flatFeeCents,
      responsibleUserId: user.id,
      templateId: input.templateId,
      openedOn: input.openedOn,
      parties: input.parties,
      tagIds: input.tagIds
    })

    await tx.insert(conflictChecks).values({
      matterId: matter!.id,
      terms: input.conflict.terms,
      results,
      matchCount: countMatches(results),
      notes: input.conflict.notes,
      performedBy: user.id
    })

    await audit(event, {
      action: 'matter.created',
      entity: 'matter',
      entityId: matter!.id,
      after: { ...matter, parties: input.parties, tagIds: input.tagIds, conflictMatches: countMatches(results) }
    }, tx)
    return matter!
  })
})
