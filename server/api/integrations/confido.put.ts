import { ConfidoSave } from '#shared/onlinePayments'

/**
 * Saves the Confido settings. A new API key is tried against Confido first,
 * and only kept when Confido accepts it.
 */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { apiKey, ...settings } = await readValidatedBody(event, ConfidoSave.parse)
  const db = useDb()
  const before = await loadConfido(db)
  const key = apiKey || before.apiKey
  if (!key) throw createError({ statusCode: 400, statusMessage: 'Paste the API key from Confido.' })
  if (/_sandbox_/.test(key) !== (settings.environment === 'sandbox')) {
    throw createError({ statusCode: 400, statusMessage: settings.environment === 'sandbox' ? 'This is a live key. Switch to "Real payments" to use it.' : 'This is a sandbox key. Switch to "Sandbox" to use it, or paste a live key.' })
  }
  const account = await confidoAccount(confidoApi(key, settings.environment))
  if (settings.operatingBankAccountId) {
    const chosen = account.bankAccounts.find(b => b.id === settings.operatingBankAccountId)
    if (!chosen) throw createError({ statusCode: 400, statusMessage: 'That bank account is not linked at Confido. Choose it again.' })
    if (chosen.category.toLowerCase().includes('trust')) throw createError({ statusCode: 400, statusMessage: 'Invoice payments are earned fees, so they go into the operating account, never trust.' })
  }
  if (settings.trustBankAccountId) {
    const chosen = account.bankAccounts.find(b => b.id === settings.trustBankAccountId)
    if (!chosen) throw createError({ statusCode: 400, statusMessage: 'That trust account is not linked at Confido. Choose it again.' })
    if (!chosen.category.toLowerCase().includes('trust')) throw createError({ statusCode: 400, statusMessage: 'Retainers are client money, so they go into the trust account only.' })
  }
  await saveConfido(db, settings, apiKey || undefined, account.firmName)
  // The audit entry records what changed, never the key.
  await audit(event, { action: 'integration.saved', entity: 'integration', entityId: 'confido', before: before.settings, after: { ...settings, newKey: !!apiKey } })
  return { ok: true, firmName: account.firmName, bankAccounts: account.bankAccounts }
})
