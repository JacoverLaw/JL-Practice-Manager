import { BillSave } from '#shared/vendorPayments'
import { bankAccounts } from '../../db/schema'
import { eq } from 'drizzle-orm'

/**
 * Saves the BILL sign-in and settings. The sign-in is tried at BILL first and
 * kept only when BILL accepts it.
 */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { devKey, password, ...settings } = await readValidatedBody(event, BillSave.parse)
  const db = useDb()
  const before = await loadBillCom(db)
  const changedLogin = !!devKey || !!password || settings.environment !== before.settings.environment
    || settings.username !== before.settings.username || settings.organizationId !== before.settings.organizationId
  const secrets = {
    devKey: devKey || before.secrets?.devKey || '',
    password: password || before.secrets?.password || '',
    // A new sign-in starts without the 30-day trust; the old one belonged to the old login.
    ...(changedLogin ? {} : { rememberMeId: before.secrets?.rememberMeId ?? null, rememberMeUntil: before.secrets?.rememberMeUntil ?? null })
  }
  if (!secrets.devKey || !secrets.password || !settings.username || !settings.organizationId) {
    throw createError({ statusCode: 400, statusMessage: 'Enter the developer key, your BILL email and password, and the organization ID.' })
  }
  if (settings.bankAccountId) {
    const [ours] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, settings.bankAccountId)).limit(1)
    if (!ours || ours.kind !== 'checking') throw createError({ statusCode: 400, statusMessage: 'Vendor bills are paid from the operating account, never trust.' })
  }
  const trial = { ...before, settings, secrets }
  const { api, organizationId } = await billComSession(trial)
  const funding = await billFundingAccounts(api)
  if (settings.fundingAccountId && !funding.some(f => f.id === settings.fundingAccountId)) {
    throw createError({ statusCode: 400, statusMessage: 'That bank account is not at BILL any more. Choose it again.' })
  }
  if (!settings.fundingAccountId && funding.length === 1) settings.fundingAccountId = funding[0]!.id
  await saveBillCom(db, settings, secrets, `Organization ${organizationId}`)
  await audit(event, { action: 'integration.saved', entity: 'integration', entityId: 'billcom', before: before.settings, after: { ...settings, newKey: !!devKey, newPassword: !!password } })
  return { ok: true, fundingAccounts: funding, settings }
})
