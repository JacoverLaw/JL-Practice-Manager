/** Forgets the scanning key. Files already attached to expenses stay. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  await forgetScanner(useDb())
  await audit(event, { action: 'integration.removed', entity: 'integration', entityId: 'anthropic' })
  return { ok: true }
})
