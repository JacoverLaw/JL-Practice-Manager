import { PlaidExchange } from '#shared/bankFeed'

/** Finishes connecting a bank after the person signed in through Plaid Link. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const body = await readValidatedBody(event, PlaidExchange.parse)
  const db = useDb()
  const { api } = await savedPlaidApi(db)
  let item
  try {
    item = await exchangePublicToken(db, api, body.publicToken, body.institutionName)
  }
  catch (e) {
    throw asHttp(e)
  }
  await audit(event, { action: 'bank_feed.connected', entity: 'plaid_item', entityId: item.id, after: { institution: item.institutionName } })
  // The first transactions can take a minute at Plaid; the regular check picks them up if they are not ready yet.
  await runBankFeedSync(db).catch(() => {})
  return { ok: true, id: item.id }
})
