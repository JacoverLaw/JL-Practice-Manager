import { eq } from 'drizzle-orm'
import { contacts, intakes } from '../../db/schema'
import { IntakeCreateInput } from '#shared/intake'
import { contactDisplayName } from '#shared/practice'

/**
 * Starts a prospect. A new would-be client becomes a contact straight away
 * (with the person who deals with the firm, for a company), so the name is in
 * every conflict check from now on, hired or not.
 */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const input = await readValidatedBody(event, IntakeCreateInput.parse)
  const db = useDb()

  if (input.formResponseId) {
    const [used] = await db.select({ id: intakes.id }).from(intakes).where(eq(intakes.formResponseId, input.formResponseId)).limit(1)
    if (used) throw createError({ statusCode: 409, statusMessage: 'That form response is already a prospect.' })
  }

  return await db.transaction(async (tx) => {
    let contactId = input.contactId
    let personId: string | null = null
    if (contactId) {
      const [existing] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, contactId)).limit(1)
      if (!existing) throw createError({ statusCode: 400, statusMessage: 'That contact no longer exists' })
    }
    else {
      const values = {
        type: input.type,
        firstName: input.type === 'person' ? input.firstName : null,
        lastName: input.type === 'person' ? input.lastName : null,
        companyName: input.type === 'company' ? input.companyName : null,
        email: input.email,
        phone: input.phone
      }
      const [c] = await tx.insert(contacts).values({ ...values, displayName: contactDisplayName(values) }).returning()
      contactId = c!.id
      const p = input.person
      if (input.type === 'company' && p && (p.firstName || p.lastName)) {
        const pv = { type: 'person' as const, firstName: p.firstName, lastName: p.lastName }
        const [person] = await tx.insert(contacts).values({
          ...pv,
          displayName: contactDisplayName(pv),
          email: p.email,
          phone: p.phone,
          jobTitle: p.jobTitle,
          companyId: contactId
        }).returning()
        personId = person!.id
      }
    }

    const [intake] = await tx.insert(intakes).values({
      contactId: contactId!,
      personId,
      title: input.title,
      source: input.source,
      referredBy: input.referredBy,
      description: input.description,
      marks: input.marks,
      goodsServices: input.goodsServices,
      deadline: input.deadline,
      otherParties: input.otherParties.filter(p => p.name.trim()),
      gmailMessageId: input.gmailMessageId,
      formResponseId: input.formResponseId,
      createdBy: user.id
    }).returning()
    await audit(event, { action: 'intake.created', entity: 'intake', entityId: intake!.id, after: intake }, tx)
    return intake!
  })
})
