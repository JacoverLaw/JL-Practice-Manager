/** Forgets the Notion secret. Nothing in Notion changes, and the names and links on matters are kept. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  await forgetNotion(useDb())
  await audit(event, { action: 'integration.removed', entity: 'integration', entityId: 'notion' })
  return { ok: true }
})
