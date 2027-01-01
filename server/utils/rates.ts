import { eq, inArray, sql } from 'drizzle-orm'
import type { RateSource } from '#shared/practice'
import { contacts, matters } from '../db/schema'
import { getSetting } from './settings'
import { ledgerFail as fail } from './ledger'

type Db = ReturnType<typeof import('./db').createDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** app_settings key holding the firm's standard hourly rate, as { cents }. */
export const STANDARD_RATE = 'standard_rate'

/** The firm's standard hourly rate, or null until one is set. */
export async function standardRateCents(db: Db | Tx): Promise<number | null> {
  return (await getSetting<{ cents: number }>(db, STANDARD_RATE))?.cents ?? null
}

/** The rate a client's matters follow when they have none of their own. */
export async function followedRate(db: Db | Tx, clientId: string | null): Promise<{ cents: number | null, from: RateSource | null }> {
  const [client] = clientId
    ? await db.select({ cents: contacts.hourlyRateCents }).from(contacts).where(eq(contacts.id, clientId)).limit(1)
    : []
  if (client?.cents != null) return { cents: client.cents, from: 'client' }
  const standard = await standardRateCents(db)
  return { cents: standard, from: standard == null ? null : 'standard' }
}

/** The rate in force on a matter: its own, else its client's, else the standard. None on a flat-fee matter. */
export async function matterRate(db: Db | Tx, matter: { billingMode: string, hourlyRateCents: number | null, clientId: string }): Promise<{ cents: number | null, from: RateSource | null }> {
  if (matter.billingMode === 'flat_fee') return { cents: null, from: null }
  if (matter.hourlyRateCents != null) return { cents: matter.hourlyRateCents, from: 'matter' }
  return await followedRate(db, matter.clientId)
}

/** The same rule inside a query that joins matters to their client in contacts. */
const standardSql = sql`(select (s.value->>'cents')::int from app_settings s where s.key = ${STANDARD_RATE})`
export const effectiveRateSql = sql<number | null>`case when ${matters.billingMode} <> 'flat_fee' then coalesce(${matters.hourlyRateCents}, ${contacts.hourlyRateCents}, ${standardSql}) end`
export const rateSourceSql = sql<RateSource | null>`case
  when ${matters.billingMode} = 'flat_fee' then null
  when ${matters.hourlyRateCents} is not null then 'matter'
  when ${contacts.hourlyRateCents} is not null then 'client'
  when ${standardSql} is not null then 'standard' end`

/**
 * Drops the matters' own rates so they follow their client's or the standard
 * one. Refuses if that would leave any of them with no rate at all. Time
 * already entered keeps the rate it was entered at.
 */
export async function clearMatterRates(tx: Tx, ids: string[]) {
  const before = await tx.select().from(matters).where(inArray(matters.id, ids)).for('update')
  const own = before.filter(m => m.hourlyRateCents != null)
  for (const clientId of new Set(own.map(m => m.clientId))) {
    if ((await followedRate(tx, clientId)).cents == null) {
      throw fail(409, 'Set your standard rate first, or these matters would have no rate.')
    }
  }
  if (!own.length) return []
  const after = await tx.update(matters).set({ hourlyRateCents: null, updatedAt: new Date() })
    .where(inArray(matters.id, own.map(m => m.id))).returning()
  return after.map(a => ({ before: own.find(b => b.id === a.id)!, after: a }))
}
