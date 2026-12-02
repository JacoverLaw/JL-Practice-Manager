/** Asks BILL to text a code to the phone on the BILL account. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  return { challengeId: await startTrust(await loadBillCom(useDb())) }
})
