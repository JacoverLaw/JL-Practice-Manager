import { WiseSave } from '#shared/vendorPayments'

/**
 * Saves the Wise token. It is tried at Wise first and kept only when Wise
 * accepts it; the business profile and its USD balance are found, and the
 * Wise balance gets its own account in the books the first time.
 */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { token, feedStartsOn, ...input } = await readValidatedBody(event, WiseSave.parse)
  const db = useDb()
  const before = await loadWise(db)
  const useToken = token || before.secrets?.token
  if (!useToken) throw createError({ statusCode: 400, statusMessage: 'Enter the API token from Wise.' })
  const api = wiseApi(useToken, input.environment)
  const { style, profiles } = await wiseProfiles(api)
  const business = profiles.filter(p => p.type === 'BUSINESS')
  const profile = profiles.find(p => p.id === input.profileId) ?? (business.length === 1 ? business[0] : null)
  if (!profile) {
    if (!profiles.length) throw createError({ statusCode: 400, statusMessage: 'Wise accepted the token but shows no profiles for it.' })
    // More than one to choose from: the card lists them and asks.
    return { ok: false, profiles }
  }
  const paths = wisePaths(style)
  const balances = await wiseBalances(api, paths, profile.id)
  const usd = balances.find(b => b.currency === 'USD')
  if (!usd) {
    const found = [...new Set(balances.map(b => b.currency).filter(Boolean))]
    const other = profiles.filter(p => p.id !== profile.id).map(p => `${p.name} (${p.type.toLowerCase()})`)
    throw createError({
      statusCode: 400,
      statusMessage: `Wise lists no USD balance for ${profile.name} (profile ${profile.id}). `
        + (found.length ? `It lists: ${found.join(', ')}. ` : 'It lists no balances at all for this profile. ')
        + (other.length ? `The token can also see ${other.join(', ')}. ` : '')
        + 'If USD shows in Wise, check that the token was made while signed in to this business, with full access.'
    })
  }
  const bankAccountId = before.settings.bankAccountId ?? await db.transaction(tx => ensureWiseBankAccount(tx))
  const settings = { environment: input.environment, profileId: profile.id, balanceId: usd.id, bankAccountId }
  await saveWise(db, settings, { token: useToken, style }, profile.name)
  // The audit entry records what changed, never the token.
  await audit(event, { action: 'integration.saved', entity: 'integration', entityId: 'wise', before: before.settings, after: { ...settings, newToken: !!token } })
  // The Bank tab's Wise feed starts today unless a day is chosen, then brings in what is there.
  const feed = await loadWiseFeed(db)
  if (feedStartsOn || !feed.startsOn) await saveWiseFeed(db, { startsOn: feedStartsOn ?? feed.startsOn ?? firmToday(), lastSyncedAt: feedStartsOn && feedStartsOn !== feed.startsOn ? null : feed.lastSyncedAt })
  await syncWiseFeed(db).catch(() => {})
  return { ok: true, profiles, profile, balanceCents: usd.valueCents }
})
