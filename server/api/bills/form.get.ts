import { desc, eq, isNull, or, sql } from 'drizzle-orm'
import { billLines, bills, ledgerAccounts } from '../../db/schema'

/**
 * What the expense form chooses from, wherever it is opened: vendors,
 * matters, accounts, what it can be paid from, and the account each vendor
 * was last booked to, so a firm expense starts on the usual one.
 */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const db = useDb()
  const ledger = await db.select({ id: ledgerAccounts.id, code: ledgerAccounts.code, name: ledgerAccounts.name, type: ledgerAccounts.type, systemKey: ledgerAccounts.systemKey })
    .from(ledgerAccounts).where(eq(ledgerAccounts.archived, false)).orderBy(ledgerAccounts.code)
  const hidden = ['operating_bank', 'trust_bank', 'client_trust_funds', 'credit_card', 'opening_balances', 'client_costs_advanced', 'due_to_shareholder', 'payroll_liabilities']
  const last = await db.selectDistinctOn([bills.vendorId], { vendorId: bills.vendorId, accountId: billLines.accountId })
    .from(billLines).innerJoin(bills, eq(bills.id, billLines.billId)).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, billLines.accountId))
    .where(or(isNull(ledgerAccounts.systemKey), sql`${ledgerAccounts.systemKey} not in ('client_costs_advanced')`))
    .orderBy(bills.vendorId, desc(bills.billedOn), desc(bills.createdAt))
  return {
    today: firmToday(),
    sources: await billPaySources(db),
    ...await bankPickLists(db),
    // A firm expense is booked to an expense account (or, rarely, an asset or liability such as equipment or a loan).
    accounts: ledger.filter(a => !hidden.includes(a.systemKey ?? '') && a.type !== 'income' && a.type !== 'equity')
      .sort((a, b) => Number(b.type === 'expense') - Number(a.type === 'expense') || a.code.localeCompare(b.code))
      .map(a => ({ id: a.id, label: `${a.code} ${a.name}`, systemKey: a.systemKey })),
    advanceAccountId: ledger.find(a => a.systemKey === 'client_costs_advanced')?.id ?? null,
    absorbedAccountId: ledger.find(a => a.systemKey === 'client_costs_paid')?.id ?? null,
    lastAccount: Object.fromEntries(last.map(l => [l.vendorId, l.accountId]))
  }
})
