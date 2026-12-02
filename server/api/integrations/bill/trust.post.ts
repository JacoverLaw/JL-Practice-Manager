import { z } from 'zod'

const Body = z.object({ challengeId: z.string().min(1).max(200), token: z.string().trim().regex(/^\d{6}$/, 'Enter the six-digit code') })

/** Checks the code from the phone; BILL then trusts this computer to pay for 30 days. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { challengeId, token } = await readValidatedBody(event, Body.parse)
  const db = useDb()
  const until = await finishTrust(db, await loadBillCom(db), challengeId, token)
  await audit(event, { action: 'integration.trusted', entity: 'integration', entityId: 'billcom', after: { until } })
  return { trustedUntil: until }
})
