export default defineEventHandler(async (event) => {
  const session = await getUserSession(event)
  if (session.user) await audit(event, { action: 'auth.logout', entity: 'user', entityId: session.user.id })
  await clearUserSession(event)
  return { ok: true }
})
