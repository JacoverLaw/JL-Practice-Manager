import { and, asc, eq, isNotNull, ne } from 'drizzle-orm'
import { contacts, matters, matterStatuses } from '../../db/schema'

/** Every client and matter billed at a rate of its own. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const db = useDb()
  const [standardCents, clients, matterRows] = await Promise.all([
    standardRateCents(db),
    db.select({ id: contacts.id, name: contacts.displayName, rateCents: contacts.hourlyRateCents })
      .from(contacts).where(isNotNull(contacts.hourlyRateCents)).orderBy(asc(contacts.displayName)),
    db.select({
      id: matters.id, number: matters.number, title: matters.title, clientName: contacts.displayName,
      rateCents: matters.hourlyRateCents, clientRateCents: contacts.hourlyRateCents, isClosed: matterStatuses.isClosed
    }).from(matters)
      .innerJoin(contacts, eq(contacts.id, matters.clientId))
      .innerJoin(matterStatuses, eq(matterStatuses.id, matters.statusId))
      .where(and(isNotNull(matters.hourlyRateCents), ne(matters.billingMode, 'flat_fee')))
      .orderBy(asc(contacts.displayName), asc(matters.title))
  ])
  return { standardCents, clients, matters: matterRows }
})
