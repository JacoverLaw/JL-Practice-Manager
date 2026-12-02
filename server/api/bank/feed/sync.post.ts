/** Asks Plaid for anything new now, instead of waiting for the regular check. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  return await runBankFeedSync(useDb())
})
