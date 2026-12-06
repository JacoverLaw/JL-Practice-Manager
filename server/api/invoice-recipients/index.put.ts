import { eq, inArray } from 'drizzle-orm'
import { RecipientListInput } from '#shared/invoiceSettings'
import { contacts, matters } from '../../db/schema'

/** Saves who a client's (or one matter's) invoices, reminders and receipts are emailed to. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const body = await readValidatedBody(event, RecipientListInput.parse)
  const db = useDb()

  if (body.matterId) {
    const [m] = await db.select({ id: matters.id }).from(matters).where(eq(matters.id, body.matterId)).limit(1)
    if (!m) throw createError({ statusCode: 404, statusMessage: 'Matter not found' })
  }
  else {
    const [c] = await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, body.clientId!)).limit(1)
    if (!c) throw createError({ statusCode: 404, statusMessage: 'Client not found' })
  }
  const ids = [...new Set(body.recipients.flatMap(r => r.contactId ? [r.contactId] : []))]
  if (ids.length) {
    const found = await db.select({ id: contacts.id }).from(contacts).where(inArray(contacts.id, ids))
    if (found.length !== ids.length) throw createError({ statusCode: 400, statusMessage: 'One of those contacts no longer exists.' })
  }

  const owner = body.matterId ? { matterId: body.matterId } : { clientId: body.clientId! }
  const before = await loadRecipientList(db, owner)
  await saveRecipientList(db, owner, body.recipients)
  const after = await loadRecipientList(db, owner)
  await audit(event, {
    action: 'invoice_recipients.saved',
    entity: body.matterId ? 'matter' : 'contact',
    entityId: body.matterId ?? body.clientId!,
    before: before.map(r => ({ name: r.name, email: r.email, cc: r.cc })),
    after: after.map(r => ({ name: r.name, email: r.email, cc: r.cc }))
  })
  return { rows: after }
})
