import { desc, eq, sql, type SQL } from 'drizzle-orm'
import { conflictChecks, contacts, intakes } from '../db/schema'
import { intakeConflictTerms, type ClientStatus } from '#shared/intake'

type Db = ReturnType<typeof useDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * Where a contact stands with the firm, worked out from their matters and
 * intakes: a client while any matter of theirs is open, a former client once
 * all are closed, a prospect while an intake is open, and "not hired" after an
 * intake closed without them hiring the firm. Null for everyone else.
 * `id` is the contact id column of the outer query, written out in full.
 */
export function clientStatusSql(id: SQL = sql`"contacts"."id"`): SQL<ClientStatus | null> {
  return sql<ClientStatus | null>`(case
    when exists (select 1 from matters m join matter_statuses s on s.id = m.status_id where m.client_id = ${id} and not s.is_closed) then 'client'
    when exists (select 1 from matters m where m.client_id = ${id}) then 'former'
    when exists (select 1 from intakes i where i.contact_id = ${id} and i.stage in ('inquiry', 'consult', 'engagement', 'ready')) then 'prospect'
    when exists (select 1 from intakes i where i.contact_id = ${id} and i.stage in ('not_hired', 'declined')) then 'not_hired'
    else null end)`
}

/** An intake with the names of its client and contact person, and its latest conflict check. */
export async function loadIntake(db: Db | Tx, id: string) {
  const [intake] = await db.select().from(intakes).where(eq(intakes.id, id)).limit(1)
  if (!intake) throw createError({ statusCode: 404, statusMessage: 'Prospect not found' })
  const [contact] = await db.select().from(contacts).where(eq(contacts.id, intake.contactId)).limit(1)
  const [person] = intake.personId
    ? await db.select().from(contacts).where(eq(contacts.id, intake.personId)).limit(1)
    : []
  const [check] = await db.select().from(conflictChecks)
    .where(eq(conflictChecks.intakeId, id)).orderBy(desc(conflictChecks.at)).limit(1)
  const terms = intakeConflictTerms({
    contactName: contact!.displayName,
    personName: person?.displayName ?? null,
    otherParties: intake.otherParties,
    marks: intake.marks
  })
  return { intake, contact: contact!, person: person ?? null, check: check ?? null, terms }
}

/** True when the latest check searched at least every name the intake now holds. */
export function checkCoversTerms(check: { terms: string[] } | null, terms: string[]): boolean {
  if (!check) return false
  const searched = new Set(check.terms.map(t => t.trim().toLowerCase()))
  return terms.every(t => searched.has(t.trim().toLowerCase()))
}
