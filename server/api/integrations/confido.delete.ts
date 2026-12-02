/** Forgets the Confido key and settings. Links already sent keep working at Confido until removed there. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  await forgetConfido(useDb())
  await audit(event, { action: 'integration.removed', entity: 'integration', entityId: 'confido' })
  return { ok: true }
})
