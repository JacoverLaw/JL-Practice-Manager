/** Forgets the Wise token. Transfers already made stay at Wise; the Wise balance account stays in the books. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const db = useDb()
  const c = await loadWise(db)
  // The account in the books outlives the token, so connecting again uses the same one.
  await forgetWise(db)
  if (c.settings.bankAccountId) await putSetting(db, 'wise', { ...c.settings, profileId: null, balanceId: null })
  await audit(event, { action: 'integration.removed', entity: 'integration', entityId: 'wise' })
  return { ok: true }
})
