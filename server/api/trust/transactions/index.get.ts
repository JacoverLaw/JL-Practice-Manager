import { TrustListQuery } from '#shared/trust'

export default defineEventHandler(async (event) => {
  await requireArea(event, 'trust')
  const query = await getValidatedQuery(event, TrustListQuery.parse)
  const db = useDb()
  return {
    rows: await trustEntries(db, query),
    balanceCents: query.matterId ? await trustBalance(db, query.matterId) : null
  }
})
