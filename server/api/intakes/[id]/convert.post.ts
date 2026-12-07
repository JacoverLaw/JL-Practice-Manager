import { z } from 'zod'
import { and, eq, inArray } from 'drizzle-orm'
import { conflictChecks, contacts, intakes, matterStatuses, matterTemplates } from '../../../db/schema'
import { IntakeConvertInput, isOpenStage } from '#shared/intake'
import { contactDisplayName } from '#shared/practice'
import { splitPersonName } from '#shared/pickers'

const Params = z.object({ id: z.string().uuid() })

/**
 * Makes the prospect a client: opens the matter with the intake's people as
 * parties, and files the reviewed conflict check with the matter. The would-be
 * client is already a contact; opening a matter for them is what makes them a
 * client. Needs a cleared conflict check that covers every name on the intake.
 */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const input = await readValidatedBody(event, IntakeConvertInput.parse)
  const db = useDb()

  const [status] = await db.select().from(matterStatuses).where(eq(matterStatuses.id, input.statusId)).limit(1)
  if (!status) throw createError({ statusCode: 400, statusMessage: 'Unknown status' })
  if (input.templateId) {
    const [t] = await db.select({ id: matterTemplates.id }).from(matterTemplates).where(eq(matterTemplates.id, input.templateId)).limit(1)
    if (!t) throw createError({ statusCode: 400, statusMessage: 'That package no longer exists' })
  }

  return await db.transaction(async (tx) => {
    const { intake, contact, person, check, terms } = await loadIntake(tx, id)
    if (!isOpenStage(intake.stage)) throw createError({ statusCode: 409, statusMessage: 'This prospect is closed' })
    if (!intake.conflictClearedAt || !checkCoversTerms(check, terms)) {
      throw createError({ statusCode: 409, statusMessage: 'Clear the conflict check before opening the client' })
    }

    const picked = input.parties.map(p => p.contactId).filter((v): v is string => !!v)
    if (picked.length) {
      const found = await tx.select({ id: contacts.id }).from(contacts).where(inArray(contacts.id, picked))
      if (found.length !== new Set(picked).size) throw createError({ statusCode: 400, statusMessage: 'One of the chosen contacts no longer exists' })
    }

    // Names typed on the intake become contacts now, so the matter's parties are real records.
    const parties: { contactId: string, role: string }[] = []
    if (person) parties.push({ contactId: person.id, role: 'Client contact' })
    for (const p of input.parties) {
      let contactId = p.contactId
      if (!contactId) {
        const values = p.type === 'company'
          ? { type: 'company' as const, companyName: p.name, firstName: null, lastName: null }
          : { type: 'person' as const, ...splitPersonName(p.name), companyName: null }
        const [c] = await tx.insert(contacts).values({ ...values, displayName: contactDisplayName(values) || p.name }).returning()
        contactId = c!.id
      }
      if (contactId !== contact.id) parties.push({ contactId, role: p.role })
    }

    const matter = await insertMatter(tx, {
      title: input.title,
      clientId: contact.id,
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
      parties,
      tagIds: input.tagIds
    })

    // The check reviewed during intake is the matter's conflict check.
    await tx.update(conflictChecks).set({ matterId: matter.id })
      .where(and(eq(conflictChecks.id, check!.id), eq(conflictChecks.intakeId, id)))

    // A retainer already paid through Confido goes onto the new matter's trust ledger, dated when it was paid.
    let retainerTrustId: string | null = intake.retainerTrustId
    if (intake.retainerPaidCents > 0 && !retainerTrustId) {
      const row = await recordTrust(tx, {
        matterId: matter.id,
        kind: 'deposit',
        date: intake.retainerPaidOn ?? firmToday(),
        amountCents: intake.retainerPaidCents,
        party: contact.displayName,
        method: 'Confido',
        reference: intake.retainerLinkId ? `Confido link ${intake.retainerLinkId}` : null,
        memo: 'Retainer'
      }, user.id)
      retainerTrustId = row.id
    }

    const now = new Date()
    const [after] = await tx.update(intakes).set({ stage: 'converted', matterId: matter.id, closedAt: now, updatedAt: now, retainerTrustId })
      .where(eq(intakes.id, id)).returning()
    if (contact.archived) await tx.update(contacts).set({ archived: false, updatedAt: now }).where(eq(contacts.id, contact.id))

    await audit(event, { action: 'intake.converted', entity: 'intake', entityId: id, before: intake, after: { ...after, matterNumber: matter.number } }, tx)
    await audit(event, { action: 'matter.created', entity: 'matter', entityId: matter.id, after: { ...matter, parties, tagIds: input.tagIds, fromIntake: id } }, tx)
    return { matter, intake: after! }
  })
})
