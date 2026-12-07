import { z } from 'zod'
import { and, asc, eq, ilike, or, sql } from 'drizzle-orm'
import { contacts } from '../../db/schema'

const Query = z.object({
  q: z.string().trim().max(200).optional(),
  type: z.enum(['person', 'company']).optional(),
  vendors: z.enum(['true']).optional(),
  status: z.enum(['client', 'former', 'prospect', 'not_hired']).optional(),
  archived: z.enum(['true', 'false']).default('false'),
  limit: z.coerce.number().int().min(1).max(5000).default(500)
})

export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const q = await getValidatedQuery(event, Query.parse)
  const like = q.q ? `%${q.q.replace(/[\\%_]/g, m => `\\${m}`)}%` : null

  const rows = await useDb().select({
    id: contacts.id,
    type: contacts.type,
    displayName: contacts.displayName,
    email: contacts.email,
    phone: contacts.phone,
    jobTitle: contacts.jobTitle,
    companyId: contacts.companyId,
    archived: contacts.archived,
    isVendor: contacts.isVendor,
    // Table names are spelled out: generated references would be unqualified here
    // and bind "id" to the inner table.
    matterCount: sql<number>`(select count(*)::int from matters m where m.client_id = "contacts"."id")`,
    clientStatus: clientStatusSql()
  }).from(contacts)
    .where(and(
      eq(contacts.archived, q.archived === 'true'),
      q.type ? eq(contacts.type, q.type) : undefined,
      q.vendors ? eq(contacts.isVendor, true) : undefined,
      q.status ? sql`${clientStatusSql()} = ${q.status}` : undefined,
      like ? or(ilike(contacts.displayName, like), ilike(contacts.email, like), ilike(contacts.phone, like)) : undefined
    ))
    .orderBy(asc(contacts.displayName))
    .limit(q.limit)
  return { rows }
})
