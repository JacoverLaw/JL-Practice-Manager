/** Asks Plaid and Wise for anything new now, instead of waiting for the regular check. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const db = useDb()
  const [plaid, wise] = await Promise.all([runBankFeedSync(db), syncWiseFeed(db)])
  return { ...plaid, connected: plaid.connected || wise.connected, added: plaid.added + wise.added, problems: [...plaid.problems, ...wise.problems] }
})
