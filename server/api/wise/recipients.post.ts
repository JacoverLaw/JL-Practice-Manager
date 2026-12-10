import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { contacts } from '../../db/schema'

const Body = z.object({ contactId: z.string().uuid(), recipientId: z.string().trim().min(1).max(40) })

/** Links a vendor to their recipient at Wise. Bank details stay at Wise, never here. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const body = await readValidatedBody(event, Body.parse)
  const db = useDb()
  const [contact] = await db.select().from(contacts).where(eq(contacts.id, body.contactId)).limit(1)
  if (!contact) throw createError({ statusCode: 404, statusMessage: 'Contact not found' })
  const { api, paths } = wiseSession(await loadWise(db))
  const recipient = await linkWiseRecipient(db, api, paths, contact.id, body.recipientId)
  await audit(event, { action: 'contact.wise_recipient_linked', entity: 'contact', entityId: contact.id, before: { wiseRecipientId: contact.wiseRecipientId }, after: { wiseRecipientId: recipient.id } })
  return { recipient }
})
