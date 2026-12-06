import { normalizeLayout } from '#shared/dashboard'

/** Puts the signed-in person's dashboard back to the default for their role. */
export default defineEventHandler(async (event) => {
  const { user } = await requireUserSession(event)
  await deleteSetting(useDb(), `dashboard:${user.id}`)
  return normalizeLayout(null, user.role)
})
