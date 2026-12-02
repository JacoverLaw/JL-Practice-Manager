/** BILL's bank accounts, to choose the one it pays from. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { api } = await billComSession(await loadBillCom(useDb()))
  return { fundingAccounts: await billFundingAccounts(api) }
})
