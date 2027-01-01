import { and, eq, isNotNull, sql } from 'drizzle-orm'
import { matters, timers } from '../db/schema'
import { matterRate } from './rates'

type Db = ReturnType<typeof useDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** Loads the matter a time entry or expense is being put on, or refuses. */
export async function requireMatter(db: Db | Tx, id: string) {
  const [matter] = await db.select().from(matters).where(eq(matters.id, id)).limit(1)
  if (!matter) throw createError({ statusCode: 400, statusMessage: 'That matter no longer exists' })
  return matter
}

/** The rate a new time entry gets: none on a flat-fee matter, otherwise the matter's own, its client's or the standard rate. */
export async function defaultRateCents(db: Db | Tx, matter: { billingMode: string, hourlyRateCents: number | null, clientId: string }) {
  return (await matterRate(db, matter)).cents
}

/** Seconds a timer has run in total, counting the stretch in progress if it is running. */
export function timerSeconds(timer: { accumulatedSeconds: number, startedAt: Date | null }, now = Date.now()): number {
  return timer.accumulatedSeconds + (timer.startedAt ? Math.max(0, Math.floor((now - timer.startedAt.getTime()) / 1000)) : 0)
}

/**
 * Pauses the user's running timers (or just one), banking the elapsed time.
 * Only one timer runs at a time so the same minutes are never counted twice.
 */
export async function pauseRunningTimers(tx: Db | Tx, userId: string, onlyId?: string) {
  await tx.update(timers).set({
    accumulatedSeconds: sql`${timers.accumulatedSeconds} + greatest(0, floor(extract(epoch from now() - ${timers.startedAt})))::int`,
    startedAt: null
  }).where(and(eq(timers.userId, userId), isNotNull(timers.startedAt), onlyId ? eq(timers.id, onlyId) : undefined))
}
