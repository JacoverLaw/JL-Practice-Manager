/** The bank: reading files, entering lines in the books, matching, rules and undo, against a real Postgres database. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDb } from '../server/utils/db'
import { runMigrations } from '../server/utils/migrate'
import { bankAccounts, bankRules, bankTransactions, contacts, expenses, ledgerAccounts, matterStatuses, matters, users } from '../server/db/schema'
import { accountTotals, postManualEntry, reverseManualEntry } from '../server/utils/accounting'
import { acceptSuggestions, categorize, ignoreTxn, importBankFile, linesFittingRule, listBankAccounts, listBankTransactions, listRules, matchToBooks, saveRule, undoTxn } from '../server/utils/bank'
import { BankRuleInput, bankDisplayName, bankGroupKey, describeRule, parseBankFile, parseCsv, ruleTextFrom } from '../shared/bank'

const CHECKING = `Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #
DEBIT,11/03/2026,"USPTO TRADEMARK FEE 571-272-1000 VA",-350.00,ACH_DEBIT,9650.00,,
CREDIT,11/04/2026,"REMOTE ONLINE DEPOSIT #          1",1500.00,CHECK_DEPOSIT,11150.00,,
DEBIT,11/05/2026,"ADOBE *ACROBAT 408-536-6000 CA",-23.99,DEBIT_CARD,11126.01,,
DEBIT,11/05/2026,"ADOBE *ACROBAT 408-536-6000 CA",-23.99,DEBIT_CARD,11102.02,,
CHECK,11/06/2026,"CHECK 1042",-800.00,CHECK_PAID,10302.02,1042,
DEBIT,11/09/2026,"Payment to Chase card ending in 4411 11/09",-1200.00,LOAN_PMT,9102.02,,
`
const CARD = `Transaction Date,Post Date,Description,Category,Type,Amount,Memo
11/02/2026,11/03/2026,WESTLAW SUBSCRIPTION,Professional Services,Sale,-400.00,
11/08/2026,11/09/2026,Payment Thank You - Web,,Payment,1200.00,
`

describe('reading a bank file', () => {
  it('splits CSV with quotes, commas and blank lines', () => {
    expect(parseCsv('﻿a,"b,c","say ""hi"""\r\n\r\n1,,3\n')).toEqual([['a', 'b,c', 'say "hi"'], ['1', '', '3']])
  })
  it('reads a Chase checking file by its headings', () => {
    const f = parseBankFile(CHECKING)
    expect(f.rows).toHaveLength(6)
    expect(f.skipped).toEqual([])
    expect(f.columns).toEqual({ date: 'Posting Date', description: 'Description', amount: 'Amount' })
    expect(f.rows[0]).toMatchObject({ postedOn: '2026-11-03', amountCents: -35000, description: 'USPTO TRADEMARK FEE 571-272-1000 VA', bankType: 'ACH_DEBIT', checkNumber: null })
    expect(f.rows[1]).toMatchObject({ amountCents: 150000, description: 'REMOTE ONLINE DEPOSIT # 1' })
    expect(f.rows[4]!.checkNumber).toBe('1042')
    // Two identical charges on one day are two lines, not one.
    expect(f.rows[2]!.key).not.toBe(f.rows[3]!.key)
  })
  it('reads a card file, using the posting date', () => {
    const f = parseBankFile(CARD)
    expect(f.rows.map(r => [r.postedOn, r.amountCents])).toEqual([['2026-11-03', -40000], ['2026-11-09', 120000]])
    expect(parseBankFile(CARD, { flip: true }).rows[0]!.amountCents).toBe(40000)
  })
  it('reads separate debit and credit columns, odd amounts, and reports what it cannot read', () => {
    const f = parseBankFile('Some bank export\nDate,Payee,Debit,Credit\n2026-11-03,Rent,"1,250.00",\n11/4/26,Client,,$900\nsoon,Bad,1,\n11/05/2026,Zero,0.00,\n11/06/2026,Paren,(12.5),\n')
    expect(f.rows.map(r => [r.postedOn, r.amountCents])).toEqual([['2026-11-03', -125000], ['2026-11-04', 90000], ['2026-11-06', -1250]])
    expect(f.skipped.map(s => s.line)).toEqual([5, 6])
    expect(() => parseBankFile('hello\nworld')).toThrow(/does not look like/)
    expect(() => parseBankFile('Date,Amount\n1/1/2026,5')).toThrow(/description/)
  })
  it('picks a short text to remember from a description', () => {
    expect(ruleTextFrom('ADOBE *ACROBAT 408-536-6000 CA')).toBe('ADOBE ACROBAT')
    expect(ruleTextFrom('USPTO TRADEMARK FEE 571-272-1000 VA')).toBe('USPTO TRADEMARK FEE')
    expect(ruleTextFrom('12345678')).toBe('12345678')
  })
})

const url = process.env.TEST_DATABASE_URL
const suite = url ? describe : describe.skip

describe('reading a bank line', () => {
  it('turns the bank\'s description into a readable name', () => {
    expect(bankDisplayName('ADOBE *ACROBAT PRO 408-536-6000 CA')).toBe('Adobe Acrobat Pro')
    expect(bankDisplayName('COMCAST BUSINESS 8771234567 PA')).toBe('Comcast Business')
    expect(bankDisplayName('ORIG CO NAME:GUSTO ORIG ID:9138864001 DESC DATE:241124 CO ENTRY DESCR:TAX')).toBe('Gusto')
    expect(bankDisplayName('ONLINE PAYMENT 4471 TO FOREIGN ASSOCIATES LLP')).toBe('Foreign Associates LLP')
    expect(bankDisplayName('REMOTE ONLINE DEPOSIT # 78410')).toBe('Remote Online Deposit')
    expect(bankDisplayName('USPTO TRADEMARK FEE 5712729000 VA')).toBe('USPTO Trademark Fee')
    expect(bankDisplayName('GUSTO PAYROLL 6FGH2K')).toBe('Gusto Payroll 6FGH2K')
    // Nothing readable left: the bank's own text is shown.
    expect(bankDisplayName('1234567890')).toBe('1234567890')
  })
  it('groups lines that look like the same payee, keeping money in and out apart', () => {
    const a = bankGroupKey({ description: 'ADOBE *ACROBAT PRO 408-536-6000 CA', amountCents: -2449 })
    expect(bankGroupKey({ description: 'ADOBE *ACROBAT PRO 408-536-6000 CA', amountCents: -2449 })).toBe(a)
    expect(bankGroupKey({ description: 'ADOBE *ACROBAT PRO 408-536-6000 CA', amountCents: 2449 })).not.toBe(a)
    expect(bankGroupKey({ description: 'COMCAST BUSINESS 8771234567 PA', amountCents: -2449 })).not.toBe(a)
  })
})

suite('the bank', () => {
  let db: ReturnType<typeof createDb>
  let userId: string
  let checking: string
  let card: string
  const acct: Record<string, string> = {}
  const bal = async (code: string) => (await accountTotals(db)).find(a => a.code === code)!.balanceCents
  const bring = (bankAccountId: string, text: string, preview = false) =>
    db.transaction(tx => importBankFile(tx, bankAccountId, { fileName: 'activity.csv', text, flip: false, preview }, userId))
  const line = async (bankAccountId: string, like: string) =>
    (await db.select().from(bankTransactions).where(sql`${bankTransactions.bankAccountId} = ${bankAccountId} and ${bankTransactions.description} ilike ${`%${like}%`}`).orderBy(bankTransactions.createdAt))[0]!
  const post = (id: string, splits: [string, number][], extra: { note?: string, remember?: string } = {}) =>
    db.transaction(tx => categorize(tx, id, { splits: splits.map(([code, amountCents]) => ({ accountId: acct[code]!, amountCents })), ...extra }, userId))

  beforeAll(async () => {
    db = createDb(url!)
    await db.execute(sql`drop schema if exists public cascade`)
    await db.execute(sql`drop schema if exists drizzle cascade`)
    await db.execute(sql`create schema public`)
    await runMigrations(url!)
    const [user] = await db.insert(users).values({ email: 'o@example.com', name: 'Owner', role: 'owner', passwordHash: 'x' }).returning()
    userId = user!.id
    for (const a of await db.select().from(ledgerAccounts)) acct[a.code] = a.id
    const banks = await db.select().from(bankAccounts)
    checking = banks.find(b => b.kind === 'checking')!.id
    card = banks.find(b => b.kind === 'credit_card')!.id
  })
  afterAll(async () => {
    await db.$client.end()
  })

  it('starts with the operating account, the card and trust, tied to their accounts in the books', async () => {
    const all = await listBankAccounts(db)
    expect(all.map(a => [a.kind, a.ledgerCode, a.toReview, a.booksCents])).toEqual([['checking', '1000', 0, 0], ['credit_card', '2000', 0, 0], ['trust', '1050', 0, 0]])
  })

  it('previews without saving, then brings a file in once', async () => {
    const preview = await bring(checking, CHECKING, true)
    expect(preview).toMatchObject({ saved: false, rowsRead: 6, added: 6, duplicates: 0, from: '2026-11-03', to: '2026-11-09', moneyInCents: 150000, moneyOutCents: 239798 })
    expect(await db.$count(bankTransactions)).toBe(0)
    expect(await bring(checking, CHECKING)).toMatchObject({ saved: true, added: 6 })
    // The same file again, and an overlapping one, add only what is new.
    expect(await bring(checking, CHECKING)).toMatchObject({ saved: false, added: 0, duplicates: 6 })
    const more = `${CHECKING}DEBIT,11/10/2026,"COMCAST BUSINESS",-120.00,ACH_DEBIT,8982.02,,\n`
    expect(await bring(checking, more)).toMatchObject({ saved: true, added: 1, duplicates: 6 })
    expect(await db.$count(bankTransactions)).toBe(7)
    await expect(bring(checking, 'nothing useful')).rejects.toThrow(/does not look like/)
    // Nothing reaches the books until a person says what each line is.
    expect(await bal('1000')).toBe(0)
  })

  it('enters money out as an expense and money in as income', async () => {
    const fee = await line(checking, 'USPTO')
    const done = await post(fee.id, [['6750', 35000]], { note: 'Halcyon filing' })
    expect(done.status).toBe('posted')
    expect(await bal('6750')).toBe(35000)
    expect(await bal('1000')).toBe(-35000)
    const dep = await line(checking, 'REMOTE ONLINE')
    await post(dep.id, [['4900', 150000]])
    expect(await bal('4900')).toBe(150000)
    expect(await bal('1000')).toBe(115000)
    await expect(post(fee.id, [['6750', 35000]])).rejects.toThrow(/already been dealt with/)
  })

  it('splits a line, and refuses parts that do not add up or accounts that are off limits', async () => {
    const check = await line(checking, 'CHECK 1042')
    await expect(post(check.id, [['6000', 50000]])).rejects.toThrow(/do not add up/)
    await expect(post(check.id, [['1000', 80000]])).rejects.toThrow(/different account/)
    await expect(post(check.id, [['1050', 80000]])).rejects.toThrow(/only through the Trust screens/)
    await expect(post(check.id, [['2100', 80000]])).rejects.toThrow(/only through the Trust screens/)
    await post(check.id, [['6000', 50000], ['6400', 30000]])
    expect(await bal('6000')).toBe(50000)
    expect(await bal('6400')).toBe(30000)
    const listed = await listBankTransactions(db, { bankAccountId: checking, status: 'done', limit: 100 })
    expect(listed.find(l => l.id === check.id)!.postedTo).toHaveLength(2)
  })

  it('remembers a choice and suggests it, without posting by itself', async () => {
    const [first, second] = await db.select().from(bankTransactions).where(sql`${bankTransactions.description} like 'ADOBE%'`)
    await post(first!.id, [['6400', 2399]], { remember: 'adobe' })
    const [again] = await db.select().from(bankTransactions).where(eq(bankTransactions.id, second!.id))
    expect(again).toMatchObject({ status: 'new', suggestedAccountId: acct['6400'] })
    expect(await db.$count(bankRules)).toBe(1)
    // A later file picks the suggestion up too.
    await bring(checking, 'Posting Date,Description,Amount\n11/20/2026,ADOBE *STOCK,-29.99\n11/21/2026,UNKNOWN SHOP,-5.00\n')
    const stock = await line(checking, 'ADOBE *STOCK')
    expect(stock.suggestedAccountId).toBe(acct['6400'])
    const unknown = await line(checking, 'UNKNOWN SHOP')
    const result = await db.transaction(tx => acceptSuggestions(tx, [again!.id, stock.id, unknown.id], userId))
    expect(result).toEqual({ posted: 2, left: 1 })
    expect(await bal('6400')).toBe(30000 + 2399 * 2 + 2999)
    expect((await line(checking, 'UNKNOWN SHOP')).status).toBe('new')
  })

  it('fits rules by text, money in or out, amount range and bank account, the most particular winning', async () => {
    await bring(checking, 'Posting Date,Description,Amount\n11/22/2026,AMAZON MKTPL 111,-15.00\n11/22/2026,AMAZON MKTPL 222,-480.00\n11/23/2026,AMAZON REFUND 333,15.00\n11/23/2026,SQ *COFFEE SHOP,-4.50\n')
    const rule = (r: Record<string, unknown> & { accountId: string }) => db.transaction(tx => saveRule(tx, null, BankRuleInput.parse(r)))
    // Small Amazon charges are office supplies; large ones are equipment. Money in is left alone.
    await rule({ contains: 'amazon', direction: 'out', maxCents: 10000, accountId: acct['6400']! })
    const big = await rule({ contains: 'amazon', direction: 'out', minCents: 10001, accountId: acct['1500']! })
    // Anything up to $5, by amount alone.
    const small = await rule({ contains: '', maxCents: 500, accountId: acct['6420']! })
    const sugg = async (like: string) => (await line(checking, like)).suggestedAccountId
    expect(await sugg('MKTPL 111')).toBe(acct['6400'])
    expect(await sugg('MKTPL 222')).toBe(acct['1500'])
    expect(await sugg('AMAZON REFUND')).toBeNull()
    expect(await sugg('COFFEE')).toBe(acct['6420'])
    // "Starts with" compares the start of the description; a longer text wins over a shorter one.
    const starts = await rule({ contains: 'amazon mktpl', textMatch: 'starts', accountId: acct['6420']! })
    expect(await sugg('MKTPL 111')).toBe(acct['6420'])
    // A rule switched off stops suggesting.
    await db.transaction(tx => saveRule(tx, starts.after.id, BankRuleInput.parse({ ...starts.after, active: false })))
    expect(await sugg('MKTPL 111')).toBe(acct['6400'])
    // "Is exactly" needs the whole description.
    await rule({ contains: 'amazon mktpl', textMatch: 'exact', accountId: acct['6420']! })
    expect(await sugg('MKTPL 111')).toBe(acct['6400'])
    await rule({ contains: 'amazon mktpl 222', textMatch: 'exact', accountId: acct['6400']! })
    expect(await sugg('MKTPL 222')).toBe(acct['6400'])
    // Testing a draft rule lists the lines it would fit, without saving it.
    const fits = await linesFittingRule(db, BankRuleInput.parse({ contains: 'amazon', minCents: 1000, maxCents: 2000, accountId: acct['6400']! }))
    expect(fits.count).toBe(2)
    expect(fits.sample.map(f => f.amountCents).sort((a, b) => a - b)).toEqual([-1500, 1500])
    // Editing a rule re-suggests; the list says how many waiting lines each rule is suggesting for.
    await db.transaction(tx => saveRule(tx, big.after.id, BankRuleInput.parse({ ...big.after, accountId: acct['6400']! })))
    const rules = await listRules(db)
    expect(rules.find(r => r.id === big.after.id)).toMatchObject({ accountId: acct['6400'], waiting: 0 })
    // The coffee and the $5.00 "UNKNOWN SHOP" line from earlier.
    expect(rules.find(r => r.id === small.after.id)!.waiting).toBe(2)
    expect(describeRule({ contains: 'amazon', textMatch: 'contains', direction: 'out', minCents: 10001, maxCents: null, bankAccount: 'Checking' }, c => `$${(c / 100).toFixed(2)}`))
      .toBe('Money out · description contains "amazon" · $100.01 or more · on Checking')
    // A rule needs some condition, and the range must run low to high.
    expect(() => BankRuleInput.parse({ contains: ' ', accountId: acct['6400']! })).toThrow(/text to look for/)
    expect(() => BankRuleInput.parse({ contains: 'x', minCents: 5, maxCents: 1, accountId: acct['6400']! })).toThrow(/lowest amount/)
    // Take these lines away again so later checks count as before.
    for (const like of ['MKTPL 111', 'MKTPL 222', 'AMAZON REFUND', 'COFFEE']) {
      const l = await line(checking, like)
      await db.delete(bankTransactions).where(eq(bankTransactions.id, l.id))
    }
  })

  it('undoes an entry by reversing it, and puts the line back for review', async () => {
    const fee = await line(checking, 'USPTO')
    const before = await bal('1000')
    const back = await db.transaction(tx => undoTxn(tx, fee.id, userId))
    expect(back).toMatchObject({ status: 'new', journalEntryId: null })
    expect(await bal('6750')).toBe(0)
    expect(await bal('1000')).toBe(before + 35000)
    await expect(db.transaction(tx => undoTxn(tx, fee.id, userId))).rejects.toThrow(/nothing to undo/)
    await post(fee.id, [['6750', 35000]])
    // An entry that came from the bank is undone on the Bank tab, not from the journal.
    const [now] = await db.select().from(bankTransactions).where(eq(bankTransactions.id, fee.id))
    await expect(db.transaction(tx => reverseManualEntry(tx, now!.journalEntryId!, 'no', userId))).rejects.toThrow(/Undo it on the Bank tab/)
  })

  it('matches a deposit to payments already in the books instead of counting them twice', async () => {
    const manual = (date: string, memo: string, cents: number) => db.transaction(tx => postManualEntry(tx, { date, memo, lines: [
      { accountId: acct['1000']!, debitCents: cents, creditCents: 0 }, { accountId: acct['4000']!, debitCents: 0, creditCents: cents }] }, userId))
    await manual('2026-11-12', 'Payment on invoice 1001', 70000)
    const second = await manual('2026-11-13', 'Payment on invoice 1002', 30000)
    await manual('2026-08-01', 'Old payment', 100000)
    await bring(checking, 'Posting Date,Description,Amount\n11/14/2026,DEPOSIT ID 99,1000.00\n11/15/2026,DEPOSIT ID 100,300.00\n')
    const income = await bal('4000')
    const books = await bal('1000')
    const listed = await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 100 })
    const big = listed.find(l => l.description === 'DEPOSIT ID 99')!
    // The old payment is too far back to offer; the two recent ones together make the deposit.
    expect(big.candidates.map(c => [c.memo, c.exact])).toEqual([['Payment on invoice 1002', false], ['Payment on invoice 1001', false]])
    const small = listed.find(l => l.description === 'DEPOSIT ID 100')!
    expect(small.candidates[0]).toMatchObject({ memo: 'Payment on invoice 1002', exact: true })

    await expect(db.transaction(tx => matchToBooks(tx, big.id, [big.candidates[0]!.lineId]))).rejects.toThrow(/do not add up/)
    const matched = await db.transaction(tx => matchToBooks(tx, big.id, big.candidates.map(c => c.lineId)))
    expect(matched.status).toBe('matched')
    // Nothing new was posted.
    expect(await bal('4000')).toBe(income)
    expect(await bal('1000')).toBe(books)
    // A books line is claimed once.
    await expect(db.transaction(tx => matchToBooks(tx, small.id, [small.candidates[0]!.lineId]))).rejects.toThrow(/no longer available/)
    // While matched, the entry cannot be reversed out from under the bank line.
    await expect(db.transaction(tx => reverseManualEntry(tx, second, 'oops', userId))).rejects.toThrow(/matched to a bank transaction/)
    const done = await listBankTransactions(db, { bankAccountId: checking, status: 'done', limit: 100 })
    expect(done.find(l => l.id === big.id)!.postedTo.sort()).toEqual(['Payment on invoice 1001', 'Payment on invoice 1002'])

    await db.transaction(tx => undoTxn(tx, big.id, userId))
    await db.transaction(tx => matchToBooks(tx, small.id, [small.candidates[0]!.lineId]))
    const mistake = await manual('2026-11-13', 'Mistake', 100000)
    await db.transaction(tx => reverseManualEntry(tx, mistake, 'oops', userId))
    const after = await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 100 })
    // Reversed entries are never offered.
    expect(after.find(l => l.id === big.id)!.candidates.map(c => c.memo)).toEqual(['Payment on invoice 1001'])
  })

  it('carries a card payment from checking to the card without counting it twice', async () => {
    await bring(card, CARD)
    const charge = await line(card, 'WESTLAW')
    await post(charge.id, [['6400', 40000]])
    expect(await bal('2000')).toBe(40000)
    // Paid from checking: entered there against the card account...
    const payment = await line(checking, 'Payment to Chase card')
    const spent = await bal('6400')
    await post(payment.id, [['2000', 120000]])
    expect(await bal('2000')).toBe(40000 - 120000)
    expect(await bal('6400')).toBe(spent)
    // ...and the same payment on the card statement matches that entry.
    const listed = await listBankTransactions(db, { bankAccountId: card, status: 'new', limit: 100 })
    const thanks = listed.find(l => l.description.startsWith('Payment Thank You'))!
    expect(thanks.candidates).toHaveLength(1)
    expect(thanks.candidates[0]).toMatchObject({ exact: true, source: 'bank' })
    await db.transaction(tx => matchToBooks(tx, thanks.id, [thanks.candidates[0]!.lineId]))
    expect(await bal('2000')).toBe(-80000)
    // The checking side cannot be undone while the card side leans on it.
    await expect(db.transaction(tx => undoTxn(tx, payment.id, userId))).rejects.toThrow(/matched to a bank transaction/)
    // The checking line's own bank side is never offered back to checking.
    const mine = await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 100 })
    expect(mine.flatMap(l => l.candidates).some(c => c.source === 'bank')).toBe(false)
  })

  it('leaves a line out of the books and brings it back', async () => {
    const shop = await line(checking, 'UNKNOWN SHOP')
    const books = await bal('1000')
    expect((await db.transaction(tx => ignoreTxn(tx, shop.id, 'Personal, repaid'))).status).toBe('ignored')
    expect(await bal('1000')).toBe(books)
    expect((await listBankTransactions(db, { bankAccountId: checking, status: 'ignored', limit: 100 })).map(l => l.note)).toEqual(['Personal, repaid'])
    expect((await db.transaction(tx => undoTxn(tx, shop.id, userId))).status).toBe('new')
  })

  it('pays a cost already on a matter, such as one from Clio, without adding a second cost', async () => {
    const [client] = await db.insert(contacts).values({ type: 'company', companyName: 'Halcyon', displayName: 'Halcyon' }).returning()
    const [status] = await db.select().from(matterStatuses).limit(1)
    const [m] = await db.insert(matters).values({ number: 7001, title: 'Halcyon mark', clientId: client!.id, statusId: status!.id, openedOn: '2026-11-01', billingMode: 'hourly' } as typeof matters.$inferInsert).returning()
    const [cost] = await db.insert(expenses).values({ matterId: m!.id, userId, incurredOn: '2026-11-18', amountCents: 21500, description: 'Foreign filing fee', kind: 'hard', billable: true, clioId: 555 }).returning()
    await bring(checking, 'Posting Date,Description,Amount\n11/20/2026,WIRE TO ASSOCIATE,-215.00\n')
    const wire = await line(checking, 'WIRE TO ASSOCIATE')
    const listed = (await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 100 })).find(l => l.id === wire.id)!
    expect(listed.costs.map(c => [c.id, c.fromClio])).toEqual([[cost!.id, true]])
    const before = await bal('1300')
    const costsBefore = await db.$count(expenses)
    // Whatever account the screen sends, a billable cost goes to client costs advanced.
    await db.transaction(tx => categorize(tx, wire.id, { splits: [{ accountId: acct['6000'] ?? acct['1300']!, amountCents: 21500 }], paysExpenseId: cost!.id }, userId))
    expect(await bal('1300')).toBe(before + 21500)
    expect(await db.$count(expenses)).toBe(costsBefore)
    const [after] = await db.select().from(bankTransactions).where(eq(bankTransactions.id, wire.id))
    expect(after).toMatchObject({ status: 'posted', expenseId: cost!.id, paidExistingExpense: true })
    // Paid now: it is not offered again.
    const again = (await listBankTransactions(db, { bankAccountId: checking, status: 'new', limit: 100 }))
    expect(again.flatMap(l => l.costs.map(c => c.id))).not.toContain(cost!.id)
    // Undo takes the payment back off and keeps the cost on the matter.
    await db.transaction(tx => undoTxn(tx, wire.id, userId))
    expect(await bal('1300')).toBe(before)
    expect(await db.$count(expenses)).toBe(costsBefore)
    // A different amount is refused.
    await db.update(expenses).set({ amountCents: 20000 }).where(eq(expenses.id, cost!.id))
    await expect(db.transaction(tx => categorize(tx, wire.id, { splits: [{ accountId: acct['1300']!, amountCents: 21500 }], paysExpenseId: cost!.id }, userId))).rejects.toThrow(/different amounts/)
  })

  it('keeps the books in balance throughout', async () => {
    const all = await accountTotals(db)
    expect(all.reduce((n, a) => n + a.debitCents, 0)).toBe(all.reduce((n, a) => n + a.creditCents, 0))
    const banks = await listBankAccounts(db)
    expect(banks.find(b => b.kind === 'checking')!.booksCents).toBe(await bal('1000'))
    expect(banks.find(b => b.kind === 'credit_card')!.booksCents).toBe(await bal('2000'))
  })
})
