import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { parseAddresses } from '#shared/invoiceSettings'
import { contacts, matters } from '../../db/schema'

const Query = z.object({
  clientId: z.string().uuid().optional(),
  matterId: z.string().uuid().optional()
}).refine(q => !!q.clientId !== !!q.matterId, 'Give a client or a matter')

/**
 * A client's or a matter's list of invoice recipients, with the client's list
 * beside a matter's, who invoices go to today, and people worth offering.
 */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const q = await getValidatedQuery(event, Query.parse)
  const db = useDb()

  let clientId = q.clientId
  if (q.matterId) {
    const [m] = await db.select({ clientId: matters.clientId }).from(matters).where(eq(matters.id, q.matterId)).limit(1)
    if (!m) throw createError({ statusCode: 404, statusMessage: 'Matter not found' })
    clientId = m.clientId
  }
  const [client] = await db.select({ id: contacts.id, displayName: contacts.displayName, email: contacts.email }).from(contacts).where(eq(contacts.id, clientId!)).limit(1)
  if (!client) throw createError({ statusCode: 404, statusMessage: 'Client not found' })

  const clientRows = await loadRecipientList(db, { clientId: client.id })
  const rows = q.matterId ? await loadRecipientList(db, { matterId: q.matterId }) : clientRows

  // Who an invoice goes to now. For a client, a matter of theirs without its own list.
  let effective: { to: string[], cc: string[], source: string }
  if (q.matterId) effective = await recipientsForMatter(db, { matterId: q.matterId, clientId: client.id, clientEmail: client.email })
  else {
    const split = splitRecipients(clientRows)
    effective = split.to.length ? { ...split, source: 'client' } : { to: parseAddresses(client.email ?? '') ?? [], cc: [], source: 'contact' }
  }

  return {
    client: { id: client.id, name: client.displayName, email: client.email },
    rows,
    clientRows,
    effective,
    candidates: await recipientCandidates(db, client.id, q.matterId)
  }
})
