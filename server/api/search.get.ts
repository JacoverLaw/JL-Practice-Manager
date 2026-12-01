import { z } from 'zod'
import { desc, eq, ilike, or, sql } from 'drizzle-orm'
import { contacts, matters } from '../db/schema'

const Query = z.object({ q: z.string().trim().min(1).max(200) })

/** Powers the command palette: matters and contacts matching what was typed. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const { q } = await getValidatedQuery(event, Query.parse)
  const like = `%${q.replace(/[\\%_]/g, m => `\\${m}`)}%`
  const db = useDb()

  const [matterRows, contactRows] = await Promise.all([
    db.select({ id: matters.id, number: matters.number, title: matters.title, clientName: contacts.displayName })
      .from(matters).innerJoin(contacts, eq(contacts.id, matters.clientId))
      .where(or(ilike(matters.title, like), ilike(matters.number, like), ilike(contacts.displayName, like), sql`word_similarity(${q}, ${matters.title}) > 0.5`))
      .orderBy(desc(sql`word_similarity(${q}, ${matters.title})`), desc(matters.openedOn))
      .limit(8),
    db.select({ id: contacts.id, displayName: contacts.displayName, type: contacts.type, email: contacts.email })
      .from(contacts)
      .where(or(ilike(contacts.displayName, like), ilike(contacts.email, like), sql`word_similarity(${q}, ${contacts.displayName}) > 0.5`))
      .orderBy(desc(sql`word_similarity(${q}, ${contacts.displayName})`))
      .limit(8)
  ])
  return { matters: matterRows, contacts: contactRows }
})
