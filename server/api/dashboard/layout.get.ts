import { DashboardLayout, normalizeLayout } from '#shared/dashboard'

/** The signed-in person's dashboard layout: their saved one, or the default for their role. */
export default defineEventHandler(async (event) => {
  const { user } = await requireUserSession(event)
  const saved = DashboardLayout.safeParse(await getSetting(useDb(), `dashboard:${user.id}`))
  return normalizeLayout(saved.success ? saved.data : null, user.role)
})
