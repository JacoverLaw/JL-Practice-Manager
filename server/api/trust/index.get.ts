/** The trust account at a glance: what each matter holds, and whether the books agree. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'trust')
  const db = useDb()
  const balances = await trustBalances(db)
  const accounts = await accountBalances(db)
  const of = (key: string) => accounts.find(a => a.systemKey === key)?.balanceCents ?? 0
  return {
    balances,
    heldCents: balances.reduce((n, b) => n + b.balanceCents, 0),
    bankCents: of('trust_bank'),
    owedCents: of('client_trust_funds')
  }
})
