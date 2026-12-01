import { asc, eq } from 'drizzle-orm'
import { matterLabel } from '#shared/practice'
import { contacts, matters, timers } from '../../db/schema'

/** The signed-in user's timers, oldest first so their order on screen is stable. */
export default defineEventHandler(async (event) => {
  const user = await requireArea(event, 'practice')
  const rows = await useDb().select({
    id: timers.id,
    matterId: timers.matterId,
    matterNumber: matters.number,
    matterTitle: matters.title,
    clientName: contacts.displayName,
    description: timers.description,
    accumulatedSeconds: timers.accumulatedSeconds,
    startedAt: timers.startedAt
  }).from(timers)
    .leftJoin(matters, eq(matters.id, timers.matterId))
    .leftJoin(contacts, eq(contacts.id, matters.clientId))
    .where(eq(timers.userId, user.id))
    .orderBy(asc(timers.createdAt))
  // The server's clock is sent along so the browser can correct for its own being off.
  return { rows: rows.map(r => ({ ...r, matterLabel: r.matterTitle === null ? null : matterLabel({ title: r.matterTitle, clientName: r.clientName ?? '' }) })), now: new Date().toISOString() }
})
