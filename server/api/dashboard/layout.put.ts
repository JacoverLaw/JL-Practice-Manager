import { DashboardLayout, normalizeLayout } from '#shared/dashboard'

/** Saves the signed-in person's dashboard layout. */
export default defineEventHandler(async (event) => {
  const { user } = await requireUserSession(event)
  const body = await readValidatedBody(event, DashboardLayout.parse)
  const layout = normalizeLayout(body, user.role)
  await putSetting(useDb(), `dashboard:${user.id}`, layout)
  return layout
})
