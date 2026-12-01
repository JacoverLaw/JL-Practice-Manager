import { sql, eq, inArray } from 'drizzle-orm'
import { matterLabel } from '#shared/practice'
import { contacts, matters, matterContacts, matterCounters } from '../db/schema'

type Db = ReturnType<typeof useDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * Sets aside the next `count` matter numbers and returns them in order.
 * Matters are numbered 1, 2, 3 and so on, for good. This runs inside the
 * caller's transaction so a rolled-back matter does not burn a number, and the
 * row lock keeps two simultaneous matters from getting the same one.
 */
export async function reserveMatterNumbers(tx: Tx, count: number): Promise<string[]> {
  if (count <= 0) return []
  // The counter table is keyed by "year" from when numbers restarted each year; row 0 is the single counter now.
  const [row] = await tx.insert(matterCounters)
    .values({ year: 0, last: count })
    .onConflictDoUpdate({ target: matterCounters.year, set: { last: sql`${matterCounters.last} + ${count}` } })
    .returning()
  return Array.from({ length: count }, (_, i) => String(row!.last - count + 1 + i))
}

export const nextMatterNumber = async (tx: Tx) => (await reserveMatterNumbers(tx, 1))[0]!

export interface ConflictInvolvement {
  matterId: string
  number: string
  title: string
  clientName: string
  role: string
}
export interface ConflictMatch {
  kind: 'contact' | 'matter'
  id: string
  name: string
  score: number
  involvements: ConflictInvolvement[]
}
export interface ConflictResult {
  term: string
  matches: ConflictMatch[]
}

/**
 * Searches every contact name and matter title for each term, using fuzzy
 * matching so near-misses ("Halcyon Robotic" vs "Halcyon Robotics, Inc.")
 * surface. For each matching contact it lists every matter they are tied to
 * and in what role. `selfContactIds` are the people being added to the new
 * matter: they always match their own name, so they are listed only when they
 * are already tied to another matter, which is exactly what a conflict check
 * has to show (a new client who is the opposing party somewhere else).
 */
export async function searchConflicts(db: Db | Tx, terms: string[], selfContactIds: string[] = []): Promise<ConflictResult[]> {
  const out: ConflictResult[] = []
  for (const raw of terms) {
    const term = raw.trim()
    if (!term) continue
    const like = `%${term.replace(/[\\%_]/g, m => `\\${m}`)}%`

    const contactRows = await db.execute<{ id: string, name: string, score: number }>(sql`
      select id, display_name as name,
             greatest(similarity(display_name, ${term}), word_similarity(${term}, display_name)) as score
      from contacts
      where (display_name ilike ${like}
             or similarity(display_name, ${term}) > 0.35
             or word_similarity(${term}, display_name) > 0.6
             or email ilike ${like})
      order by score desc
      limit 25`)
    const candidates = [...contactRows]

    const matterRows = await db.execute<{ id: string, number: string, title: string, client: string, score: number }>(sql`
      select m.id, m.number, m.title, c.display_name as client,
             greatest(similarity(m.title, ${term}), word_similarity(${term}, m.title)) as score
      from matters m join contacts c on c.id = m.client_id
      where m.title ilike ${like} or word_similarity(${term}, m.title) > 0.6
      order by score desc
      limit 25`)

    const ids = candidates.map(r => r.id)
    const involvement = new Map<string, ConflictInvolvement[]>()
    if (ids.length) {
      const clientName = sql<string>`(select c.display_name from contacts c where c.id = "matters"."client_id")`
      const asClient = await db.select({ contactId: matters.clientId, matterId: matters.id, number: matters.number, title: matters.title, clientName })
        .from(matters).where(inArray(matters.clientId, ids))
      const asParty = await db.select({ contactId: matterContacts.contactId, matterId: matters.id, number: matters.number, title: matters.title, clientName, role: matterContacts.role })
        .from(matterContacts).innerJoin(matters, eq(matters.id, matterContacts.matterId))
        .where(inArray(matterContacts.contactId, ids))
      for (const r of [...asClient.map(r => ({ ...r, role: 'Client' })), ...asParty]) {
        const list = involvement.get(r.contactId) ?? []
        list.push({ matterId: r.matterId, number: r.number, title: r.title, clientName: r.clientName, role: r.role })
        involvement.set(r.contactId, list)
      }
    }

    const found = candidates.filter(r => !selfContactIds.includes(r.id) || involvement.has(r.id))

    out.push({
      term,
      matches: [
        ...found.map(r => ({ kind: 'contact' as const, id: r.id, name: r.name, score: Number(r.score), involvements: involvement.get(r.id) ?? [] })),
        ...[...matterRows].map(r => ({ kind: 'matter' as const, id: r.id, name: matterLabel({ title: r.title, clientName: r.client }), score: Number(r.score), involvements: [] }))
      ]
    })
  }
  return out
}

export function countMatches(results: ConflictResult[]): number {
  return results.reduce((n, r) => n + r.matches.length, 0)
}

/** Refuses to continue unless every id refers to an existing contact. */
export async function assertContactsExist(db: Db | Tx, ids: string[]) {
  const unique = [...new Set(ids)]
  if (!unique.length) return
  const rows = await db.select({ id: contacts.id }).from(contacts).where(inArray(contacts.id, unique))
  if (rows.length !== unique.length) {
    throw createError({ statusCode: 400, statusMessage: 'One of the selected contacts no longer exists' })
  }
}

/** Drops whichever fee does not apply to the billing mode, so a stale figure never lingers. */
export function templateValues<T extends { billingMode: string, hourlyRateCents: number | null, flatFeeCents: number | null }>(input: T): T {
  return {
    ...input,
    hourlyRateCents: input.billingMode === 'flat_fee' ? null : input.hourlyRateCents,
    flatFeeCents: input.billingMode === 'hourly' ? null : input.flatFeeCents
  }
}
