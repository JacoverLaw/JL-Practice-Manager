import { PlaidAccountLink } from '#shared/bankFeed'

/** Ties an account at the bank to one of ours (or unties it), and sets the day its lines start coming in. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const id = getRouterParam(event, 'id')!
  const input = await readValidatedBody(event, PlaidAccountLink.parse)
  const r = await linkAccount(useDb(), id, input)
  await audit(event, { action: 'bank_feed.account_tied', entity: 'plaid_account', entityId: id, before: r.before, after: { bankAccountId: r.after.bankAccountId, startsOn: r.after.startsOn } })
  return r.after
})
