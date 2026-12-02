import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { bankAccounts, bankMatches, bankTransactions, journalLines, ledgerAccounts, payrollRunLines, payrollRuns } from '../db/schema'
import { defaultWithdrawals, parseGustoPayroll, payrollPlan, payrollTotals, type PayrollRunInput } from '#shared/payroll'
import { TRUST_ONLY_ACCOUNTS, ledgerFail, postEntry, reverseEntry, type PostLine } from './ledger'
import { matchToBooks } from './bank'

type Db = ReturnType<typeof useDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
const longDate = (d: string) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`))

async function payrollAccounts(db: Db | Tx) {
  const rows = await db.select({ id: ledgerAccounts.id, key: ledgerAccounts.systemKey }).from(ledgerAccounts)
    .where(inArray(ledgerAccounts.systemKey, ['officer_salary', 'staff_wages', 'payroll_taxes', 'employee_benefits', 'payroll_liabilities']))
  const by = new Map(rows.map(r => [r.key, r.id]))
  return { officer: by.get('officer_salary') ?? null, staff: by.get('staff_wages') ?? null }
}

/**
 * Enters a payroll run in the books, in one entry dated the day the money left
 * the bank, and ties each withdrawal to the bank line it matches if that line
 * has already been brought in.
 */
export async function postPayrollRun(tx: Tx, input: PayrollRunInput, userId: string | null) {
  const plan = payrollPlan(input)
  if (plan.errors.length) throw ledgerFail(400, plan.errors[0]!)
  if (input.debitDate > addDays(input.checkDate, 7)) throw ledgerFail(400, 'Gusto takes the money before payday, so the withdrawal date should not be long after the check date.')
  if (input.periodStart && input.periodEnd && input.periodEnd < input.periodStart) throw ledgerFail(400, 'The pay period ends before it starts.')

  const [bank] = await tx.select().from(bankAccounts).where(eq(bankAccounts.id, input.bankAccountId)).limit(1)
  if (!bank) throw ledgerFail(400, 'That bank account no longer exists.')
  if (bank.kind !== 'checking') throw ledgerFail(409, 'Payroll is paid from the operating account, never from trust or the card.')

  const ids = [...new Set([...input.employees.map(e => e.wageAccountId), ...(input.reimbursementAccountId ? [input.reimbursementAccountId] : [])])]
  const accounts = await tx.select().from(ledgerAccounts).where(inArray(ledgerAccounts.id, ids))
  if (accounts.length !== ids.length) throw ledgerFail(400, 'One of the accounts no longer exists.')
  for (const a of accounts) {
    if (a.systemKey && TRUST_ONLY_ACCOUNTS.includes(a.systemKey)) throw ledgerFail(409, `"${a.name}" changes only through the Trust screens.`)
    if (a.archived) throw ledgerFail(409, `"${a.name}" is archived.`)
    if (a.type !== 'expense') throw ledgerFail(400, `"${a.name}" is not an expense account. Wages and reimbursements are expenses.`)
  }

  // The same run brought in twice would double the wages.
  const t = plan.totals
  const [same] = await tx.select({ id: payrollRuns.id }).from(payrollRuns)
    .where(and(eq(payrollRuns.status, 'posted'), eq(payrollRuns.checkDate, input.checkDate), eq(payrollRuns.grossCents, t.grossCents), eq(payrollRuns.netPayCents, t.netPayCents))).limit(1)
  if (same) throw ledgerFail(409, `A payroll run paid on ${longDate(input.checkDate)} with the same pay is already in the books.`)

  // Wages by account, so officer salary and staff wages show separately on the profit and loss.
  const wages = new Map<string, number>()
  for (const e of input.employees) if (e.grossCents > 0) wages.set(e.wageAccountId, (wages.get(e.wageAccountId) ?? 0) + e.grossCents)
  const debits: PostLine[] = [
    ...[...wages].map(([id, cents]) => ({ account: { id }, debitCents: cents })),
    { account: 'payroll_taxes', debitCents: t.employerTaxesCents },
    { account: 'employee_benefits', debitCents: t.employerContributionsCents },
    ...(input.reimbursementAccountId ? [{ account: { id: input.reimbursementAccountId }, debitCents: t.reimbursementsCents }] : [])
  ]
  const credits: PostLine[] = [
    ...input.withdrawals.map(w => ({ account: { id: bank.ledgerAccountId }, creditCents: w.amountCents })),
    { account: 'payroll_liabilities', creditCents: plan.liabilityCents }
  ]
  const period = input.periodStart && input.periodEnd ? ` (${longDate(input.periodStart)} to ${longDate(input.periodEnd)})` : ''
  const journalEntryId = await postEntry(tx, {
    date: input.debitDate,
    memo: `Payroll paid ${longDate(input.checkDate)}${period}`,
    source: 'payroll',
    userId,
    lines: [...debits, ...credits].filter(l => (l.debitCents ?? 0) > 0 || (l.creditCents ?? 0) > 0)
  })
  const [run] = await tx.insert(payrollRuns).values({
    provider: input.provider, checkDate: input.checkDate, debitDate: input.debitDate, periodStart: input.periodStart, periodEnd: input.periodEnd,
    bankAccountId: bank.id, ...t, liabilityCents: plan.liabilityCents, withdrawals: input.withdrawals,
    reimbursementAccountId: input.reimbursementAccountId, journalEntryId, fileName: input.fileName, memo: input.memo, createdBy: userId
  }).returning()
  await tx.insert(payrollRunLines).values(input.employees.map((e, position) => ({
    runId: run!.id, position, employeeName: e.name, wageAccountId: e.wageAccountId,
    grossCents: e.grossCents, employeeTaxesCents: e.employeeTaxesCents, deductionsCents: e.deductionsCents, reimbursementsCents: e.reimbursementsCents,
    netPayCents: e.netPayCents, employerTaxesCents: e.employerTaxesCents, employerContributionsCents: e.employerContributionsCents
  })))
  const matched = await matchRunToBank(tx, run!.id)
  return { run: run!, matched }
}

/** The bank side of a run's entry: one line per withdrawal, with the bank line each is matched to. */
async function runBankLines(db: Db | Tx, run: typeof payrollRuns.$inferSelect) {
  const [bank] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, run.bankAccountId)).limit(1)
  return await db.select({
    lineId: journalLines.id, amountCents: journalLines.creditCents,
    bankTransactionId: bankMatches.bankTransactionId, postedOn: bankTransactions.postedOn, description: bankTransactions.description
  }).from(journalLines)
    .leftJoin(bankMatches, eq(bankMatches.journalLineId, journalLines.id))
    .leftJoin(bankTransactions, eq(bankTransactions.id, bankMatches.bankTransactionId))
    .where(and(eq(journalLines.entryId, run.journalEntryId), eq(journalLines.accountId, bank!.ledgerAccountId)))
    .orderBy(asc(journalLines.id))
}

/**
 * Finds the run's withdrawals among the bank lines still waiting for review and
 * matches them: each withdrawal to a line of the same amount, or all of them to
 * one line when Gusto took the whole run at once. A line that mentions Gusto,
 * then the one closest in date, is preferred. Returns how many bank lines were matched.
 */
export async function matchRunToBank(tx: Tx, runId: string) {
  const [run] = await tx.select().from(payrollRuns).where(eq(payrollRuns.id, runId)).limit(1)
  if (!run || run.status !== 'posted') return 0
  const open = (await runBankLines(tx, run)).filter(l => !l.bankTransactionId)
  if (!open.length) return 0
  const waiting = await tx.select().from(bankTransactions)
    .where(and(eq(bankTransactions.bankAccountId, run.bankAccountId), eq(bankTransactions.status, 'new'), sql`${bankTransactions.amountCents} < 0`,
      sql`${bankTransactions.postedOn} between ${addDays(run.debitDate, -5)} and ${addDays(run.debitDate, 10)}`))
  const rank = (t: typeof waiting[number]) => [t.description.toLowerCase().includes('gusto') ? 0 : 1, Math.abs(Date.parse(t.postedOn) - Date.parse(run.debitDate))]
  const best = (cents: number, taken: Set<string>) => waiting.filter(t => -t.amountCents === cents && !taken.has(t.id))
    .sort((a, b) => {
      const [ga, da] = rank(a)
      const [gb, db] = rank(b)
      return ga! - gb! || da! - db!
    })[0]
  const taken = new Set<string>()
  let matched = 0
  const left: typeof open = []
  for (const l of open) {
    const t = best(l.amountCents, taken)
    if (!t) {
      left.push(l)
      continue
    }
    await matchToBooks(tx, t.id, [l.lineId])
    taken.add(t.id)
    matched++
  }
  if (left.length > 1) {
    const t = best(left.reduce((n, l) => n + l.amountCents, 0), taken)
    if (t) {
      await matchToBooks(tx, t.id, left.map(l => l.lineId))
      matched++
    }
  }
  return matched
}

/**
 * Voids a run: its entry is reversed on its own date, so no period shows wages
 * that were never paid. Bank lines matched to it go back to the review list.
 */
export async function voidPayrollRun(tx: Tx, id: string, reason: string, userId: string | null) {
  const [before] = await tx.select().from(payrollRuns).where(eq(payrollRuns.id, id)).for('update').limit(1)
  if (!before) throw ledgerFail(404, 'Payroll run not found')
  if (before.status === 'void') throw ledgerFail(409, 'This payroll run is already void.')
  const lines = await runBankLines(tx, before)
  const released = [...new Set(lines.map(l => l.bankTransactionId).filter((v): v is string => !!v))]
  if (released.length) {
    // A bank line matched to this run and something else as well stays; the person sorts that out on the Bank tab.
    const shared = await tx.select({ id: bankMatches.bankTransactionId }).from(bankMatches).innerJoin(journalLines, eq(journalLines.id, bankMatches.journalLineId))
      .where(and(inArray(bankMatches.bankTransactionId, released), sql`${journalLines.entryId} <> ${before.journalEntryId}`)).limit(1)
    if (shared.length) throw ledgerFail(409, 'A bank line matched to this run is also matched to something else. Undo that line on the Bank tab first.')
    await tx.delete(bankMatches).where(inArray(bankMatches.bankTransactionId, released))
    await tx.update(bankTransactions).set({ status: 'new', updatedAt: new Date() }).where(inArray(bankTransactions.id, released))
  }
  await reverseEntry(tx, before.journalEntryId, { date: before.debitDate, memo: `Payroll run voided: ${reason}`, userId })
  const [run] = await tx.update(payrollRuns).set({ status: 'void', voidReason: reason, voidedAt: new Date() }).where(eq(payrollRuns.id, id)).returning()
  return { before, run: run!, released: released.length }
}

const matchedLines = sql<number>`(select count(*) from bank_matches bm join journal_lines jl on jl.id = bm.journal_line_id
  join bank_accounts ba on ba.ledger_account_id = jl.account_id and ba.id = "payroll_runs"."bank_account_id"
  where jl.entry_id = "payroll_runs"."journal_entry_id")::int`

/** Payroll runs for a year, newest first, with the year's totals. */
export async function listPayrollRuns(db: Db | Tx, year: number) {
  const rows = await db.select({
    id: payrollRuns.id, provider: payrollRuns.provider, checkDate: payrollRuns.checkDate, debitDate: payrollRuns.debitDate,
    periodStart: payrollRuns.periodStart, periodEnd: payrollRuns.periodEnd, status: payrollRuns.status,
    grossCents: payrollRuns.grossCents, employeeTaxesCents: payrollRuns.employeeTaxesCents, deductionsCents: payrollRuns.deductionsCents,
    reimbursementsCents: payrollRuns.reimbursementsCents, netPayCents: payrollRuns.netPayCents, employerTaxesCents: payrollRuns.employerTaxesCents,
    employerContributionsCents: payrollRuns.employerContributionsCents, liabilityCents: payrollRuns.liabilityCents, withdrawals: payrollRuns.withdrawals,
    people: sql<number>`(select count(*) from payroll_run_lines l where l.run_id = "payroll_runs"."id")::int`,
    matchedLines
  }).from(payrollRuns)
    .where(sql`${payrollRuns.checkDate} between ${`${year}-01-01`} and ${`${year}-12-31`}`)
    .orderBy(desc(payrollRuns.checkDate), desc(payrollRuns.createdAt))
  const posted = rows.filter(r => r.status === 'posted')
  return {
    rows: rows.map(r => ({ ...r, matched: r.matchedLines })),
    totals: { ...payrollTotals(posted), runs: posted.length, liabilityCents: posted.reduce((n, r) => n + r.liabilityCents, 0) }
  }
}

export async function loadPayrollRun(db: Db | Tx, id: string) {
  const [run] = await db.select({ run: payrollRuns, bank: bankAccounts.name }).from(payrollRuns)
    .innerJoin(bankAccounts, eq(bankAccounts.id, payrollRuns.bankAccountId)).where(eq(payrollRuns.id, id)).limit(1)
  if (!run) throw ledgerFail(404, 'Payroll run not found')
  const people = await db.select({
    name: payrollRunLines.employeeName, account: ledgerAccounts.name, code: ledgerAccounts.code,
    grossCents: payrollRunLines.grossCents, employeeTaxesCents: payrollRunLines.employeeTaxesCents, deductionsCents: payrollRunLines.deductionsCents,
    reimbursementsCents: payrollRunLines.reimbursementsCents, netPayCents: payrollRunLines.netPayCents, employerTaxesCents: payrollRunLines.employerTaxesCents,
    employerContributionsCents: payrollRunLines.employerContributionsCents
  }).from(payrollRunLines).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, payrollRunLines.wageAccountId))
    .where(eq(payrollRunLines.runId, id)).orderBy(asc(payrollRunLines.position))
  const entry = await db.select({ code: ledgerAccounts.code, account: ledgerAccounts.name, debitCents: journalLines.debitCents, creditCents: journalLines.creditCents })
    .from(journalLines).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, journalLines.accountId))
    .where(eq(journalLines.entryId, run.run.journalEntryId)).orderBy(desc(journalLines.debitCents), asc(ledgerAccounts.code))
  const bankLines = await runBankLines(db, run.run)
  // The bank side, in the order the withdrawals were listed, each with the bank line it matched.
  const withdrawals = run.run.withdrawals.map((w, i) => {
    const line = bankLines.filter(l => l.amountCents === w.amountCents)[run.run.withdrawals.slice(0, i).filter(x => x.amountCents === w.amountCents).length]
    return { ...w, bank: line?.bankTransactionId ? { postedOn: line.postedOn!, description: line.description! } : null }
  })
  return { ...run.run, bank: run.bank, people, entry, withdrawals }
}

/**
 * Reads a Gusto report and readies each run in it for review: the wage account
 * each person was put to last time (officer salary otherwise), whether the run
 * is already in the books, and the day its withdrawals reached the bank if
 * those lines have been brought in.
 */
export async function previewGustoFile(db: Db | Tx, text: string) {
  let file
  try {
    file = parseGustoPayroll(text)
  }
  catch (e: any) {
    throw ledgerFail(400, e.message)
  }
  if (!file.runs.length) throw ledgerFail(400, 'No pay could be read from this file.')
  const { officer } = await payrollAccounts(db)
  const names = [...new Set(file.runs.flatMap(r => r.employees.map(e => e.name)))]
  const last = names.length
    ? [...await db.execute<{ name: string, account: string }>(sql`
        select distinct on (lower(l.employee_name)) lower(l.employee_name) as name, l.wage_account_id::text as account
        from payroll_run_lines l join payroll_runs r on r.id = l.run_id
        where lower(l.employee_name) in ${sql`(${sql.join(names.map(n => sql`${n.toLowerCase()}`), sql`, `)})`}
        order by lower(l.employee_name), r.check_date desc`)]
    : []
  const remembered = new Map(last.map(r => [r.name, r.account]))
  const [checking] = await db.select({ id: bankAccounts.id }).from(bankAccounts).where(eq(bankAccounts.kind, 'checking')).orderBy(asc(bankAccounts.name)).limit(1)
  const runs = []
  for (const r of file.runs) {
    const totals = payrollTotals(r.employees)
    const withdrawals = defaultWithdrawals(totals)
    const [dup] = await db.select({ id: payrollRuns.id }).from(payrollRuns)
      .where(and(eq(payrollRuns.status, 'posted'), eq(payrollRuns.checkDate, r.checkDate), eq(payrollRuns.grossCents, totals.grossCents), eq(payrollRuns.netPayCents, totals.netPayCents))).limit(1)
    let debitDate = r.checkDate
    let found = 0
    if (checking) {
      const amounts = [...withdrawals.map(w => w.amountCents), withdrawals.reduce((n, w) => n + w.amountCents, 0)].map(c => -c)
      const hits = await db.select({ postedOn: bankTransactions.postedOn, amountCents: bankTransactions.amountCents }).from(bankTransactions)
        .where(and(eq(bankTransactions.bankAccountId, checking.id), inArray(bankTransactions.amountCents, amounts),
          sql`${bankTransactions.postedOn} between ${addDays(r.checkDate, -10)} and ${addDays(r.checkDate, 2)}`))
        .orderBy(asc(bankTransactions.postedOn))
      if (hits[0]) debitDate = hits[0].postedOn
      found = hits.length
    }
    runs.push({
      ...r,
      debitDate,
      bankLinesFound: found,
      alreadyPosted: !!dup,
      bankAccountId: checking?.id ?? null,
      withdrawals,
      employees: r.employees.map(e => ({ ...e, wageAccountId: remembered.get(e.name.toLowerCase()) ?? officer }))
    })
  }
  return { runs, columns: file.columns, skipped: file.skipped }
}

/** What the payroll screens choose from. */
export async function payrollChoices(db: Db | Tx) {
  const accounts = await db.select({ id: ledgerAccounts.id, code: ledgerAccounts.code, name: ledgerAccounts.name, systemKey: ledgerAccounts.systemKey })
    .from(ledgerAccounts).where(and(eq(ledgerAccounts.type, 'expense'), eq(ledgerAccounts.archived, false))).orderBy(asc(ledgerAccounts.code))
  const banks = await db.select({ id: bankAccounts.id, name: bankAccounts.name }).from(bankAccounts).where(eq(bankAccounts.kind, 'checking')).orderBy(asc(bankAccounts.name))
  const { officer, staff } = await payrollAccounts(db)
  return { accounts, banks, officerAccountId: officer, staffAccountId: staff }
}
