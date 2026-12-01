export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  await deleteSetting(useDb(), 'invoice_logo')
  await audit(event, { action: 'settings.logo_removed', entity: 'settings', entityId: 'invoice_logo' })
  return { ok: true }
})
