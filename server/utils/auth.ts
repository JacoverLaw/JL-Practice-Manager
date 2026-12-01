import type { H3Event } from 'h3'
import { canAccess, type Area } from '#shared/roles'

/** Requires a signed-in user who may use the given area of the app. */
export async function requireArea(event: H3Event, area: Area) {
  const { user } = await requireUserSession(event)
  if (!canAccess(user.role, area)) {
    throw createError({ statusCode: 403, statusMessage: 'Not allowed for your role' })
  }
  return user
}
