import { sql, eq, inArray } from 'drizzle-orm'
import { matterLabel } from '#shared/practice'
import { contacts, matters, matterContacts, matterCounters, matterTags } from '../db/schema'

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
/** A prospective client's intake that a name turns up in. */
export interface ConflictIntake {
  intakeId: string
  title: string
  clientName: string
  /** How the name figures in it, such as "Prospective client" or "Opposing party". */
  role: string
  /** Where the intake stands: open, not hired, declined, converted. */
  stage: string
}
export interface ConflictMatch {
  /** `intake`: a name typed on a prospect's intake that is not a contact. */
  kind: 'contact' | 'matter' | 'intake'
  id: string
  name: string
  score: number
  involvements: ConflictInvolvement[]
  intakes?: ConflictIntake[]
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
export async function searchConflicts(db: Db | Tx, terms: string[], selfContactIds: string[] = [], opts: { selfIntakeId?: string } = {}): Promise<ConflictResult[]> {
  const selfIntake = opts.selfIntakeId ?? null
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

    // Prospects, hired or not, are owed confidentiality (Rule 1.18), so their intakes count too.
    const intakeInvolvement = new Map<string, ConflictIntake[]>()
    if (ids.length) {
      const idList = sql.join(ids.map(id => sql`${id}::uuid`), sql`, `)
      const rows = await db.execute<{ contact_id: string, person_id: string | null, id: string, title: string, client: string, stage: string }>(sql`
        select i.contact_id, i.person_id, i.id, i.title, c.display_name as client, i.stage::text as stage
        from intakes i join contacts c on c.id = i.contact_id
        where (i.contact_id in (${idList}) or i.person_id in (${idList}))
          and (${selfIntake}::uuid is null or i.id <> ${selfIntake}::uuid)
          and i.stage <> 'converted'`)
      for (const r of rows) {
        for (const [cid, role] of [[r.contact_id, 'Prospective client'], [r.person_id, 'Contact for prospective client']] as const) {
          if (!cid || !ids.includes(cid)) continue
          const list = intakeInvolvement.get(cid) ?? []
          list.push({ intakeId: r.id, title: r.title, clientName: r.client, role, stage: r.stage })
          intakeInvolvement.set(cid, list)
        }
      }
    }

    // Names typed on an intake, such as the owner of a conflicting mark, are not contacts yet.
    const partyRows = await db.execute<{ id: string, title: string, client: string, stage: string, name: string, role: string, score: number }>(sql`
      select i.id, i.title, c.display_name as client, i.stage::text as stage, p->>'name' as name, p->>'role' as role,
             greatest(similarity(p->>'name', ${term}), word_similarity(${term}, p->>'name')) as score
      from intakes i join contacts c on c.id = i.contact_id, jsonb_array_elements(i.other_parties) p
      where ((p->>'name') ilike ${like}
             or similarity(p->>'name', ${term}) > 0.35
             or word_similarity(${term}, p->>'name') > 0.6)
        and (${selfIntake}::uuid is null or i.id <> ${selfIntake}::uuid)
      order by score desc
      limit 25`)

    const found = candidates.filter(r => !selfContactIds.includes(r.id) || involvement.has(r.id) || intakeInvolvement.has(r.id))

    out.push({
      term,
      matches: [
        ...found.map(r => ({ kind: 'contact' as const, id: r.id, name: r.name, score: Number(r.score), involvements: involvement.get(r.id) ?? [], intakes: intakeInvolvement.get(r.id) ?? [] })),
        ...[...partyRows].map(r => ({ kind: 'intake' as const, id: r.id, name: r.name, score: Number(r.score), involvements: [], intakes: [{ intakeId: r.id, title: r.title, clientName: r.client, role: r.role, stage: r.stage }] })),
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

export interface NewMatter {
  title: string
  clientId: string
  statusId: string
  practiceArea: string | null
  description: string | null
  clientReference: string | null
  billingMode: 'hourly' | 'flat_fee' | 'mixed'
  hourlyRateCents: number | null
  flatFeeCents: number | null
  responsibleUserId: string
  templateId: string | null
  openedOn: string
  parties: { contactId: string, role: string }[]
  tagIds: string[]
}

/** Numbers and writes a matter with its parties and tags, inside the caller's transaction. */
export async function insertMatter(tx: Tx, m: NewMatter) {
  const number = await nextMatterNumber(tx)
  const [matter] = await tx.insert(matters).values({
    number,
    title: m.title,
    clientId: m.clientId,
    statusId: m.statusId,
    practiceArea: m.practiceArea,
    description: m.description,
    clientReference: m.clientReference,
    billingMode: m.billingMode,
    hourlyRateCents: m.billingMode === 'flat_fee' ? null : m.hourlyRateCents,
    flatFeeCents: m.billingMode === 'hourly' ? null : m.flatFeeCents,
    responsibleUserId: m.responsibleUserId,
    templateId: m.templateId,
    openedOn: m.openedOn
  }).returning()
  if (m.parties.length) {
    await tx.insert(matterContacts).values(m.parties.map(p => ({ matterId: matter!.id, ...p }))).onConflictDoNothing()
  }
  if (m.tagIds.length) {
    await tx.insert(matterTags).values(m.tagIds.map(tagId => ({ matterId: matter!.id, tagId }))).onConflictDoNothing()
  }
  return matter!
}
