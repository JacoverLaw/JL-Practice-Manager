/** Email sending details. The password itself is never returned. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'billing')
  const db = useDb()
  const settings = await loadEmailSettings(db)
  return { settings, hasPassword: !!(await loadSmtpPassword(db)), ready: emailReady(settings) }
})
