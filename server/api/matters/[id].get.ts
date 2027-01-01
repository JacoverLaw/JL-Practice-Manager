import { z } from 'zod'
import { asc, desc, eq } from 'drizzle-orm'
import { conflictChecks, contacts, matterContacts, matterStatuses, matterTags, matterTemplates, matters, tags, users } from '../../db/schema'

const Params = z.object({ id: z.string().uuid() })

export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()

  const [row] = await db.select({
    matter: matters,
    client: { id: contacts.id, displayName: contacts.displayName, email: contacts.email, phone: contacts.phone },
    status: matterStatuses,
    responsible: users.name,
    templateName: matterTemplates.name
  }).from(matters)
    .innerJoin(contacts, eq(contacts.id, matters.clientId))
    .innerJoin(matterStatuses, eq(matterStatuses.id, matters.statusId))
    .leftJoin(users, eq(users.id, matters.responsibleUserId))
    .leftJoin(matterTemplates, eq(matterTemplates.id, matters.templateId))
    .where(eq(matters.id, id)).limit(1)
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Matter not found' })

  const parties = await db.select({
    contactId: contacts.id, displayName: contacts.displayName, email: contacts.email, phone: contacts.phone, role: matterContacts.role
  }).from(matterContacts).innerJoin(contacts, eq(contacts.id, matterContacts.contactId))
    .where(eq(matterContacts.matterId, id)).orderBy(asc(matterContacts.role), asc(contacts.displayName))

  const matterTagRows = await db.select({ id: tags.id, name: tags.name, color: tags.color })
    .from(matterTags).innerJoin(tags, eq(tags.id, matterTags.tagId))
    .where(eq(matterTags.matterId, id)).orderBy(asc(tags.name))

  const [conflict] = await db.select().from(conflictChecks).where(eq(conflictChecks.matterId, id)).orderBy(desc(conflictChecks.at)).limit(1)

  return { ...row, rate: await matterRate(db, row.matter), parties, tags: matterTagRows, conflict: conflict ?? null }
})
