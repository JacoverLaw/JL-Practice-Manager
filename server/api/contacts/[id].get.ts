import { z } from 'zod'
import { asc, desc, eq, or, sql } from 'drizzle-orm'
import type { ClientStatus } from '#shared/intake'
import { contacts, intakes, matters, matterContacts, matterStatuses } from '../../db/schema'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()

  const [contact] = await db.select().from(contacts).where(eq(contacts.id, id)).limit(1)
  if (!contact) throw createError({ statusCode: 404, statusMessage: 'Contact not found' })

  const [company] = contact.companyId
    ? await db.select({ id: contacts.id, displayName: contacts.displayName }).from(contacts).where(eq(contacts.id, contact.companyId)).limit(1)
    : []

  const people = contact.type === 'company'
    ? await db.select({ id: contacts.id, displayName: contacts.displayName, jobTitle: contacts.jobTitle, email: contacts.email })
        .from(contacts).where(eq(contacts.companyId, id)).orderBy(asc(contacts.displayName))
    : []

  const cols = { id: matters.id, number: matters.number, title: matters.title, status: matterStatuses.name, statusColor: matterStatuses.color, openedOn: matters.openedOn, clientName: sql<string>`(select c.display_name from contacts c where c.id = "matters"."client_id")` }
  const asClient = await db.select(cols).from(matters)
    .innerJoin(matterStatuses, eq(matterStatuses.id, matters.statusId))
    .where(eq(matters.clientId, id)).orderBy(desc(matters.openedOn))
  const asParty = await db.select({ ...cols, role: matterContacts.role }).from(matterContacts)
    .innerJoin(matters, eq(matters.id, matterContacts.matterId))
    .innerJoin(matterStatuses, eq(matterStatuses.id, matters.statusId))
    .where(eq(matterContacts.contactId, id)).orderBy(desc(matters.openedOn))

  const [statusRow] = await db.execute<{ status: ClientStatus | null }>(sql`select ${clientStatusSql(sql`${id}::uuid`)} as status`)
  const intakeRows = await db.select({ id: intakes.id, title: intakes.title, stage: intakes.stage, createdAt: intakes.createdAt, closedAt: intakes.closedAt, closedReason: intakes.closedReason })
    .from(intakes).where(or(eq(intakes.contactId, id), eq(intakes.personId, id))).orderBy(desc(intakes.createdAt))

  return {
    contact,
    clientStatus: statusRow?.status ?? null,
    intakes: intakeRows,
    company: company ?? null,
    people,
    matters: [...asClient.map(m => ({ ...m, role: 'Client' })), ...asParty]
  }
})
