import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { bankAccounts, bankTransactions, billLines, billPayments, bills, contacts, expenseFiles, expenses, ledgerAccounts, matters, vendorPaymentOrders } from '../db/schema'
import { clientCostAccount } from '#shared/billing'
import { randomUUID } from 'node:crypto'
import { WAITING_DAYS, expenseBillBlock, splitBillPayment, splitByWeight, type BillInput, type BillPaymentInput, type ClioCostToBill, type MarkBillsPaidInput, type OpenBill, type PayBillsInput } from '#shared/bills'
import { PaymentFees, allocateFee, feeDescription, rescaleLines, type PayMethod } from '#shared/vendorPayments'
import { rateFrom, usdLines } from '#shared/currency'
import { getSetting } from './settings'
import { TRUST_ONLY_ACCOUNTS, firmToday, ledgerFail, postEntry, reverseEntry } from './ledger'

type Db = ReturnType<typeof useDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

async function lockBill(tx: Tx, id: string) {
  const [bill] = await tx.select().from(bills).where(eq(bills.id, id)).for('update').limit(1)
  if (!bill) throw ledgerFail(404, 'Bill not found')
  return bill
}

/**
 * Takes a bill's client costs back off their matters. Refuses once one has
 * gone on an invoice. A cost copied from Clio was there before the bill, so it
 * is only let go of and stays on its matter.
 */
async function removeMatterCosts(tx: Tx, billId: string) {
  const ids = (await tx.select({ id: billLines.expenseId }).from(billLines).where(eq(billLines.billId, billId))).map(l => l.id).filter((v): v is string => !!v)
  if (!ids.length) return
  const rows = await tx.select({ id: expenses.id, invoiceId: expenses.invoiceId }).from(expenses).where(and(inArray(expenses.id, ids), isNull(expenses.clioId)))
  if (rows.some(r => r.invoiceId)) throw ledgerFail(409, 'A cost from this bill is on an invoice for its matter. Take it off the invoice first.')
  await tx.update(billLines).set({ expenseId: null }).where(eq(billLines.billId, billId))
  if (rows.length) await tx.delete(expenses).where(inArray(expenses.id, rows.map(r => r.id)))
}

/**
 * Creates a bill, or replaces an unpaid one. Nothing is posted to the books:
 * on the cash basis the cost counts when it is paid. A line on a matter puts
 * a billable cost on that matter straight away, so it can go on the client's
 * next invoice.
 */
export async function saveBill(tx: Tx, id: string | null, input: BillInput, userId: string | null, opts: { usdTotalCents?: number } = {}) {
  const before = id ? await lockBill(tx, id) : null
  // In another currency the dollars come from the rate (or, once paid, from what it cost), never from the screen.
  const currency = (input.currency ?? 'USD').toUpperCase()
  const foreign = currency !== 'USD'
  if (foreign) {
    if (!input.rate || !(input.rate > 0)) throw ledgerFail(400, `Enter the exchange rate for ${currency}.`)
    if (input.lines.some(l => !l.foreignAmount || !(l.foreignAmount > 0))) throw ledgerFail(400, `Enter every amount in ${currency}.`)
    const usd = usdLines(input.lines.map(l => l.foreignAmount!), input.rate, opts.usdTotalCents)
    if (usd.some(c => c <= 0)) throw ledgerFail(400, 'At that rate one of the amounts comes to less than a cent. Check the rate.')
    input = { ...input, currency, lines: input.lines.map((l, i) => ({ ...l, amountCents: usd[i]! })) }
  }
  const foreignTotal = foreign ? input.lines.reduce((n, l) => n + l.foreignAmount!, 0) : null
  if (before && before.status === 'void') throw ledgerFail(409, 'This bill is void.')
  if (before && before.paidCents > 0) throw ledgerFail(409, 'This bill has payments on it. Remove them before changing it.')

  const [vendor] = await tx.update(contacts).set({ isVendor: true }).where(eq(contacts.id, input.vendorId)).returning({ id: contacts.id })
  if (!vendor) throw ledgerFail(400, 'That vendor is no longer in your contacts.')
  if (input.dueOn && input.dueOn < input.billedOn) throw ledgerFail(400, 'The due date is before the bill date.')

  const accountIds = [...new Set(input.lines.map(l => l.accountId))]
  const accounts = await tx.select().from(ledgerAccounts).where(inArray(ledgerAccounts.id, accountIds))
  if (accounts.length !== accountIds.length) throw ledgerFail(400, 'One of the accounts no longer exists.')
  const bankLedgers = new Set((await tx.select({ id: bankAccounts.ledgerAccountId }).from(bankAccounts)).map(b => b.id))
  for (const a of accounts) {
    if (a.systemKey && TRUST_ONLY_ACCOUNTS.includes(a.systemKey)) throw ledgerFail(409, `"${a.name}" changes only through the Trust screens.`)
    if (bankLedgers.has(a.id)) throw ledgerFail(400, `"${a.name}" is a bank account. Choose what the bill is for; what it is paid from is chosen when you pay it.`)
    if (a.archived) throw ledgerFail(409, `"${a.name}" is archived.`)
  }
  const matterIds = [...new Set(input.lines.map(l => l.matterId).filter((v): v is string => !!v))]
  const found = matterIds.length ? await tx.select({ id: matters.id }).from(matters).where(inArray(matters.id, matterIds)) : []
  if (found.length !== matterIds.length) throw ledgerFail(400, 'One of the matters no longer exists.')
  if (matterIds.length && !userId) throw ledgerFail(400, 'A client cost needs a signed-in user.')

  const totalCents = input.lines.reduce((n, l) => n + l.amountCents, 0)
  const values = {
    vendorId: input.vendorId, number: input.number, billedOn: input.billedOn, dueOn: input.dueOn, memo: input.memo, totalCents,
    currency, foreignTotal: foreignTotal == null ? null : foreignTotal.toFixed(2), rate: foreign ? String(input.rate) : null, updatedAt: new Date()
  }
  if (foreign && before?.billExternalId) throw ledgerFail(409, 'This expense is also at BILL, which is paid in dollars here. Remove it from BILL before changing its currency.')
  let bill
  // On a change, a line that stays on the same matter keeps its cost, with the category and billable choice made for it.
  const kept = new Map<number, string>()
  // Costs from Clio already on an invoice: the bill can change around them, the cost itself cannot.
  const fixed = new Set<string>()
  if (before) {
    const old = await tx.select({ position: billLines.position, matterId: billLines.matterId, expenseId: billLines.expenseId, amountCents: billLines.amountCents }).from(billLines).where(eq(billLines.billId, before.id))
    const costIds = old.map(l => l.expenseId).filter((v): v is string => !!v)
    const costs = costIds.length ? await tx.select({ id: expenses.id, invoiceId: expenses.invoiceId, clioId: expenses.clioId, billedInClio: expenses.billedInClio }).from(expenses).where(inArray(expenses.id, costIds)) : []
    if (costs.some(c => c.invoiceId && c.clioId == null)) throw ledgerFail(409, 'A cost from this bill is on an invoice for its matter. Take it off the invoice first.')
    for (const l of old) if (l.expenseId && l.matterId && input.lines[l.position]?.matterId === l.matterId) kept.set(l.position, l.expenseId)
    const gone = costIds.filter(id => ![...kept.values()].includes(id))
    // Taking it off the bill would leave it on the matter and put a second one wherever the line went.
    if (costs.some(c => c.clioId != null && gone.includes(c.id))) throw ledgerFail(409, 'This cost was copied from Clio, so it stays on its matter. To take it out of Accounts payable, delete this expense there; the cost itself is kept.')
    for (const c of costs) {
      if (!c.invoiceId && !c.billedInClio) continue
      fixed.add(c.id)
      const line = old.find(l => l.expenseId === c.id)!
      if (input.lines[line.position]?.amountCents !== line.amountCents) throw ledgerFail(409, 'The client has been invoiced for this cost, so its amount cannot be changed here.')
    }
    await tx.delete(billLines).where(eq(billLines.billId, before.id))
    if (gone.length) await tx.delete(expenses).where(inArray(expenses.id, gone))
    ;[bill] = await tx.update(bills).set(values).where(eq(bills.id, before.id)).returning()
  }
  else {
    ;[bill] = await tx.insert(bills).values({ ...values, createdBy: userId }).returning()
  }
  for (const [position, line] of input.lines.entries()) {
    let expenseId: string | null = kept.get(position) ?? null
    // The bill's note is internal, so it never becomes the wording a client sees.
    const description = line.description || (input.number ? `Invoice ${input.number}` : 'Vendor invoice')
    if (expenseId && fixed.has(expenseId)) {
      // Left as the client was billed for it.
    }
    else if (expenseId) {
      await tx.update(expenses).set({
        amountCents: line.amountCents, vendorId: input.vendorId, incurredOn: input.billedOn, description,
        ...(line.billable !== undefined ? { billable: line.billable } : {}),
        ...(line.category !== undefined ? { category: line.category } : {}), updatedAt: new Date()
      }).where(eq(expenses.id, expenseId))
    }
    else if (line.matterId) {
      const [expense] = await tx.insert(expenses).values({
        matterId: line.matterId, userId: userId!, incurredOn: input.billedOn, amountCents: line.amountCents,
        description, category: line.category ?? null, kind: 'hard', billable: line.billable ?? true, vendorId: input.vendorId
      }).returning({ id: expenses.id })
      expenseId = expense!.id
    }
    await tx.insert(billLines).values({
      billId: bill!.id, position, accountId: line.accountId, description: line.description, amountCents: line.amountCents, matterId: line.matterId, expenseId,
      foreignAmount: foreign ? line.foreignAmount!.toFixed(2) : null
    })
  }
  if (input.fileIds?.length) {
    const claimed = await tx.update(expenseFiles).set({ billId: bill!.id }).where(and(inArray(expenseFiles.id, input.fileIds), sql`${expenseFiles.expenseId} is null and ${expenseFiles.billId} is null`)).returning({ id: expenseFiles.id })
    if (claimed.length !== new Set(input.fileIds).size) throw ledgerFail(409, 'One of the attached files is gone or already belongs to another expense. Attach it again.')
  }
  bill = await markPaid(tx, bill!, input.paid ?? null, userId)
  return { before, bill: bill! }
}

/**
 * Records what the person said about paying it. Paid from a bank account or
 * card: nothing posts; it waits for that line on the Bank tab. Paid
 * personally: posted now, owed back to the owner. Not paid: an ordinary
 * unpaid expense in accounts payable.
 */
async function markPaid(tx: Tx, bill: typeof bills.$inferSelect, paid: { on: string, from: string | null } | null, userId: string | null) {
  if (paid?.from) {
    const [from] = await tx.select().from(bankAccounts).where(eq(bankAccounts.id, paid.from)).limit(1)
    if (!from) throw ledgerFail(400, 'That bank account no longer exists.')
    if (from.kind === 'trust') throw ledgerFail(409, 'Firm costs are never paid from the trust account.')
    if (paid.on > firmToday()) throw ledgerFail(400, 'The date paid cannot be in the future.')
    const [b] = await tx.update(bills).set({ markedPaidOn: paid.on, markedPaidFrom: from.id }).where(eq(bills.id, bill.id)).returning()
    return b!
  }
  const [b] = await tx.update(bills).set({ markedPaidOn: null, markedPaidFrom: null }).where(eq(bills.id, bill.id)).returning()
  if (paid) return (await payBill(tx, bill.id, { paidOn: paid.on, amountCents: b!.totalCents, bankAccountId: null, reference: null }, userId)).bill
  return b!
}

/** The bill an expense is on, if any. Void bills have already let go of their costs. */
export async function expenseBill(tx: Tx | Db, expenseId: string) {
  const [row] = await tx.select({ lineId: billLines.id, billId: bills.id, status: bills.status, paidCents: bills.paidCents, totalCents: bills.totalCents })
    .from(billLines).innerJoin(bills, eq(bills.id, billLines.billId)).where(eq(billLines.expenseId, expenseId)).limit(1)
  return row ?? null
}

/**
 * Puts an expense already on a matter, entered here or copied from Clio, into
 * the bills to pay as a one-line bill from its vendor. The expense stays the
 * matter's cost, so there is never a second one; the bill tracks that the
 * vendor is still owed.
 */
export async function billForExpense(tx: Tx, expenseId: string, opts: { number: string | null, dueOn: string | null, accountId: string | null, vendorId?: string | null }, userId: string) {
  const [expense] = await tx.select().from(expenses).where(eq(expenses.id, expenseId)).for('update').limit(1)
  if (!expense) throw ledgerFail(404, 'Expense not found')
  const vendorId = expense.vendorId ?? opts.vendorId
  if (!vendorId) throw ledgerFail(400, 'Choose who the expense is paid to, so the bill has a vendor.')
  const [fromBank] = await tx.select({ id: bankTransactions.id }).from(bankTransactions).where(eq(bankTransactions.expenseId, expenseId)).limit(1)
  const onBill = await expenseBill(tx, expenseId)
  const block = expenseBillBlock({
    billStatus: onBill ? (onBill.status === 'paid' ? 'paid' : 'open') : null,
    fromBank: !!fromBank,
    fromBillPayment: !!expense.billPaymentId
  })
  if (block) throw ledgerFail(409, block)
  if (opts.dueOn && opts.dueOn < expense.incurredOn) throw ledgerFail(400, 'The due date is before the expense date.')
  const [account] = opts.accountId
    ? await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, opts.accountId)).limit(1)
    : await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.systemKey, clientCostAccount(expense))).limit(1)
  if (!account) throw ledgerFail(400, 'Choose an account for the bill.')
  if (account.systemKey && TRUST_ONLY_ACCOUNTS.includes(account.systemKey)) throw ledgerFail(409, `"${account.name}" changes only through the Trust screens.`)
  if (account.archived) throw ledgerFail(409, `"${account.name}" is archived.`)
  const [isBank] = await tx.select({ id: bankAccounts.id }).from(bankAccounts).where(eq(bankAccounts.ledgerAccountId, account.id)).limit(1)
  if (isBank) throw ledgerFail(400, `"${account.name}" is a bank account. Choose what the bill is for.`)
  await tx.update(contacts).set({ isVendor: true }).where(eq(contacts.id, vendorId))
  if (!expense.vendorId) await tx.update(expenses).set({ vendorId }).where(eq(expenses.id, expenseId))
  const [bill] = await tx.insert(bills).values({
    vendorId, number: opts.number, billedOn: expense.incurredOn, dueOn: opts.dueOn, memo: null, totalCents: expense.amountCents, createdBy: userId
  }).returning()
  await tx.insert(billLines).values({ billId: bill!.id, position: 0, accountId: account.id, description: expense.description.slice(0, 500), amountCents: expense.amountCents, matterId: expense.matterId, expenseId })
  return bill!
}

/**
 * Costs copied from Clio that could still be owed to a vendor: hard costs with
 * no bill and no bank line. Clio's copy does not say which are paid, so the
 * owner picks them from Clio's own list of unpaid bills.
 */
export async function clioCostsToBill(db: Db | Tx): Promise<ClioCostToBill[]> {
  const rows = await db.execute<Record<string, any>>(sql`
    select e.id, e.incurred_on::text as incurred_on, e.amount_cents, e.description, m.title as matter, e.vendor_id, v.display_name as vendor,
      (e.invoice_id is not null or e.billed_in_clio) as invoiced,
      (select json_build_object('id', b.id, 'number', b.number, 'billedOn', b.billed_on::text) from bills b
        where b.vendor_id = e.vendor_id and b.total_cents = e.amount_cents and b.status <> 'void' and abs(b.billed_on - e.incurred_on) <= 60
          and not exists (select 1 from bill_lines bl join expenses o on o.id = bl.expense_id where bl.bill_id = b.id and o.clio_id is not null)
        order by abs(b.billed_on - e.incurred_on) limit 1) as same_as_bill
    from expenses e join matters m on m.id = e.matter_id left join contacts v on v.id = e.vendor_id
    where e.clio_id is not null and e.kind = 'hard' and not e.written_off and e.bill_payment_id is null
      and not exists (select 1 from bank_transactions bt where bt.expense_id = e.id)
      and not exists (select 1 from bill_lines bl where bl.expense_id = e.id)
    order by e.incurred_on desc, e.id limit 5000`)
  return [...rows].map(r => ({
    id: r.id, incurredOn: r.incurred_on, amountCents: Number(r.amount_cents), description: r.description ?? '', matter: r.matter,
    vendorId: r.vendor_id, vendor: r.vendor, invoiced: !!r.invoiced, sameAsBill: r.same_as_bill ?? null
  }))
}

/** After a copy from Clio changed a cost: its bill follows, unless money has gone out on it or it is at BILL. */
export async function syncBillFromClio(tx: Tx, expense: { id: string, amountCents: number, matterId: string }) {
  const link = await expenseBill(tx, expense.id)
  if (!link || link.status !== 'open' || link.paidCents > 0) return
  const [bill] = await tx.select({ atBill: bills.billExternalId, currency: bills.currency }).from(bills).where(eq(bills.id, link.billId)).limit(1)
  if (bill!.atBill || bill!.currency !== 'USD') return
  await syncBillFromExpense(tx, expense)
}

/** Keeps a bill in step when its expense is changed under Time and expenses. */
export async function syncBillFromExpense(tx: Tx, expense: { id: string, amountCents: number, matterId: string }) {
  const link = await expenseBill(tx, expense.id)
  if (!link) return
  const bill = await lockBill(tx, link.billId)
  const [line] = await tx.select().from(billLines).where(eq(billLines.id, link.lineId)).limit(1)
  if (line!.amountCents !== expense.amountCents && bill.paidCents > 0) throw ledgerFail(409, 'This expense is on a bill that has payments. Remove the payments on Accounting, Bills before changing the amount.')
  await tx.update(billLines).set({ amountCents: expense.amountCents, matterId: expense.matterId }).where(eq(billLines.id, link.lineId))
  await tx.update(bills).set({ totalCents: sql`(select coalesce(sum(amount_cents), 0)::int from bill_lines where bill_id = ${bill.id})`, updatedAt: new Date() }).where(eq(bills.id, bill.id))
}

/** Cancels an unpaid bill, keeping it on record. */
export async function voidBill(tx: Tx, id: string) {
  const before = await lockBill(tx, id)
  if (before.status === 'void') throw ledgerFail(409, 'This bill is already void.')
  if (before.paidCents > 0) throw ledgerFail(409, 'This bill has payments on it. Remove them before voiding it.')
  await removeMatterCosts(tx, id)
  const [bill] = await tx.update(bills).set({ status: 'void', updatedAt: new Date() }).where(eq(bills.id, id)).returning()
  return { before, bill: bill! }
}

async function recalcBill(tx: Tx, id: string) {
  const [sum] = await tx.select({ cents: sql<number>`coalesce(sum(${billPayments.amountCents}), 0)::int` }).from(billPayments).where(eq(billPayments.billId, id))
  const paidCents = Number(sum?.cents ?? 0)
  const [bill] = await tx.update(bills)
    .set({ paidCents, status: sql`case when ${bills.status} = 'void' then 'void' when ${paidCents} >= ${bills.totalCents} then 'paid' else 'open' end`, updatedAt: new Date() })
    .where(eq(bills.id, id)).returning()
  return bill!
}

/** The firm's per-payment fees, and whether a client's share is passed on. */
export async function loadPaymentFees(db: Db | Tx) {
  const parsed = PaymentFees.safeParse(await getSetting(db, 'payment_fees') ?? {})
  return parsed.success ? parsed.data : PaymentFees.parse({})
}

/**
 * Changes an unpaid bill to a new dollar total, keeping each line's matter
 * cost. A bill in another currency keeps its amounts in that currency and
 * takes the rate the dollars come to; a bill in dollars has its lines
 * changed in proportion. Refuses once a cost from it is on a client's
 * invoice, since the client was billed the old amount.
 */
export async function changeBillTo(tx: Tx, billId: string, totalCents: number, userId: string | null) {
  const bill = await lockBill(tx, billId)
  if (bill.status !== 'open') throw ledgerFail(409, bill.status === 'void' ? 'This expense is deleted.' : 'This expense is already paid.')
  if (bill.paidCents > 0) throw ledgerFail(409, 'This expense already has a payment on it, so its amount cannot be changed to match.')
  if (bill.billExternalId) throw ledgerFail(409, 'This expense is also at BILL. Remove it there first.')
  const lines = await tx.select().from(billLines).where(eq(billLines.billId, billId)).orderBy(asc(billLines.position))
  const foreign = bill.currency !== 'USD' && bill.foreignTotal != null
  if (bill.totalCents === totalCents && !foreign) return bill
  const rate = foreign ? rateFrom(totalCents, Number(bill.foreignTotal)) : null
  if (bill.totalCents === totalCents && Number(bill.rate) === rate) return bill
  const amounts = foreign ? lines.map(l => l.amountCents) : rescaleLines(lines.map(l => l.amountCents), totalCents)
  if (!foreign && amounts.some(a => a <= 0)) throw ledgerFail(400, 'Changing the expense to that amount would leave a part at zero. Change it by hand.')
  await saveBill(tx, billId, {
    vendorId: bill.vendorId, number: bill.number, billedOn: bill.billedOn, dueOn: bill.dueOn, memo: bill.memo, paid: null, fileIds: [], currency: bill.currency, rate,
    lines: lines.map((l, i) => ({ accountId: l.accountId, description: l.description, amountCents: amounts[i]!, matterId: l.matterId, billable: undefined, category: undefined, foreignAmount: l.foreignAmount == null ? null : Number(l.foreignAmount) }))
  }, userId ?? bill.createdBy, foreign ? { usdTotalCents: totalCents } : {})
  // Changing the amount is not a change of mind about how it was paid.
  const [after] = await tx.update(bills).set({ markedPaidOn: bill.markedPaidOn, markedPaidFrom: bill.markedPaidFrom }).where(eq(bills.id, billId)).returning()
  return after!
}

/**
 * A payment in dollars that pays a bill in another currency in full: the
 * bill is changed to the dollars paid, the rate it came to is kept, and its
 * client costs follow. Only for a foreign bill with nothing paid yet.
 */
export async function settleForeignBill(tx: Tx, billId: string, usdCents: number, userId: string | null) {
  const bill = await lockBill(tx, billId)
  if (bill.currency === 'USD') throw ledgerFail(400, 'Only an expense in another currency is changed to what it cost in dollars.')
  if (bill.paidCents > 0) throw ledgerFail(409, 'This expense already has a payment on it, so it is no longer changed to match a payment.')
  return await changeBillTo(tx, billId, usdCents, userId)
}

/**
 * Records money paid toward a bill and enters it in the books: the bill's
 * accounts are charged and the bank or card it was paid from goes down (or,
 * for the card, what is owed on it goes up).
 *
 * A fee for sending it (a wire fee, BILL's charge) is entered in the same
 * entry on its own bank line, so the bank's separate fee line matches it. A
 * share of the fee for a client's matter becomes its own billable cost on that
 * matter, booked as a cost advanced, when the firm passes fees on; the rest is
 * the firm's bank fee.
 */
export async function payBill(tx: Tx, billId: string, input: Omit<BillPaymentInput, 'method' | 'feeCents' | 'settle'> & { method?: PayMethod | null, feeCents?: number, paymentGroup?: string | null, settle?: boolean }, userId: string | null, bankTransactionId: string | null = null) {
  if (input.settle) await settleForeignBill(tx, billId, input.amountCents, userId)
  const bill = await lockBill(tx, billId)
  if (bill.status === 'void') throw ledgerFail(409, 'This bill is void.')
  const balance = bill.totalCents - bill.paidCents
  if (input.amountCents > balance) throw ledgerFail(400, balance > 0 ? 'That is more than the balance due on this bill.' : 'This bill is already paid in full.')
  if (input.paidOn > firmToday()) throw ledgerFail(400, 'The payment date cannot be in the future.')
  // No bank account: the owner paid it personally, so the firm owes it back to them.
  const [from] = input.bankAccountId ? await tx.select().from(bankAccounts).where(eq(bankAccounts.id, input.bankAccountId)).limit(1) : [null]
  if (input.bankAccountId && !from) throw ledgerFail(400, 'That bank account no longer exists.')
  if (from?.kind === 'trust') throw ledgerFail(409, 'Firm costs are never paid from the trust account. A cost paid for a client from trust is a disbursement on the matter\'s trust ledger.')
  if (!from && bankTransactionId) throw ledgerFail(400, 'A bank line pays from its own account.')
  const feeCents = from ? input.feeCents ?? 0 : 0
  const credit = (cents: number) => from ? { account: { id: from.ledgerAccountId }, creditCents: cents } : { account: 'due_to_shareholder' as const, creditCents: cents }

  const [vendor] = await tx.select({ name: contacts.displayName }).from(contacts).where(eq(contacts.id, bill.vendorId)).limit(1)
  const lines = await tx.select({ accountId: billLines.accountId, amountCents: billLines.amountCents, matterId: billLines.matterId, clientId: matters.clientId })
    .from(billLines).leftJoin(matters, eq(matters.id, billLines.matterId))
    .where(eq(billLines.billId, billId)).orderBy(asc(billLines.position))
  const parts = splitBillPayment(lines.map(l => l.amountCents), bill.paidCents, input.amountCents)
  const fees = feeCents > 0
    ? allocateFee(lines.map((l, i) => ({ amountCents: parts[i]!, matterId: l.matterId })), feeCents, (await loadPaymentFees(tx)).passThrough)
    : []
  const clientOf = new Map(lines.map(l => [l.matterId, l.clientId]))
  const journalEntryId = await postEntry(tx, {
    date: input.paidOn,
    memo: `${from ? 'Paid' : 'Paid personally'}: ${vendor?.name ?? 'vendor'}${bill.number ? ` #${bill.number}` : ''}`,
    source: 'bill',
    userId,
    lines: [
      ...lines.map((l, i) => ({ account: { id: l.accountId }, debitCents: parts[i]!, matterId: l.matterId, clientId: l.clientId })).filter(l => l.debitCents > 0),
      ...fees.map(f => f.matterId
        ? { account: 'client_costs_advanced' as const, debitCents: f.cents, matterId: f.matterId, clientId: clientOf.get(f.matterId) ?? null }
        : { account: 'merchant_fees' as const, debitCents: f.cents }),
      credit(input.amountCents),
      ...(feeCents > 0 ? [credit(feeCents)] : [])
    ]
  })
  const [payment] = await tx.insert(billPayments).values({
    billId, paidOn: input.paidOn, amountCents: input.amountCents, bankAccountId: from?.id ?? null, paidPersonally: !from, reference: input.reference ?? null,
    method: input.method ?? null, feeCents, journalEntryId, bankTransactionId, paymentGroup: input.paymentGroup ?? null, createdBy: userId
  }).returning()
  const costUser = userId ?? bill.createdBy
  for (const f of fees) {
    if (!f.matterId) continue
    if (!costUser) throw ledgerFail(400, 'A fee passed on to a client needs a signed-in user.')
    await tx.insert(expenses).values({
      matterId: f.matterId, userId: costUser, incurredOn: input.paidOn, amountCents: f.cents,
      description: feeDescription(input.method ?? null, vendor?.name ?? 'vendor', bill.number),
      kind: 'hard', billable: true, vendorId: null, billPaymentId: payment!.id
    })
  }
  // Once money is recorded, any "paid, waiting for the bank" note has done its job.
  await tx.update(bills).set({ markedPaidOn: null, markedPaidFrom: null }).where(eq(bills.id, billId))
  return { payment: payment!, bill: await recalcBill(tx, billId), journalEntryId, bankLedgerAccountId: from?.ledgerAccountId ?? null }
}

/**
 * One payment (a check, a wire, an ACH) that covers several bills, possibly
 * from different vendors. Each bill gets its own payment and entry, as if
 * paid alone, and they share a group so the one bank line finds them all
 * together. A fee for sending it is divided across the bills in proportion,
 * so each client's matter carries only its share.
 */
export async function payBills(tx: Tx, input: PayBillsInput, userId: string | null) {
  if (new Set(input.bills.map(b => b.billId)).size !== input.bills.length) throw ledgerFail(400, 'The same expense was chosen twice.')
  const fees = splitByWeight(input.bankAccountId ? input.feeCents : 0, input.bills.map(b => b.amountCents))
  const paymentGroup = input.bills.length > 1 ? randomUUID() : null
  const done = []
  for (const [i, part] of input.bills.entries()) {
    const r = await payBill(tx, part.billId, {
      paidOn: input.paidOn, amountCents: part.amountCents, bankAccountId: input.bankAccountId, reference: input.reference,
      method: input.method, feeCents: fees[i]!, paymentGroup, settle: part.settle
    }, userId)
    done.push({ billId: part.billId, payment: r.payment, bill: r.bill })
  }
  return { paymentGroup, paid: done }
}

/**
 * Several bills paid with one payment that the bank feed has not shown yet:
 * nothing posts; each waits, marked paid on that day from that account, and
 * the bank line is offered all of them together when it arrives.
 */
export async function markBillsPaid(tx: Tx, input: MarkBillsPaidInput) {
  if (new Set(input.billIds).size !== input.billIds.length) throw ledgerFail(400, 'The same expense was chosen twice.')
  const [from] = await tx.select().from(bankAccounts).where(eq(bankAccounts.id, input.from)).limit(1)
  if (!from) throw ledgerFail(400, 'That bank account no longer exists.')
  if (from.kind === 'trust') throw ledgerFail(409, 'Firm costs are never paid from the trust account.')
  if (input.on > firmToday()) throw ledgerFail(400, 'The date paid cannot be in the future.')
  const marked = []
  for (const id of input.billIds) {
    const bill = await lockBill(tx, id)
    if (bill.status !== 'open') throw ledgerFail(409, `${bill.number ? `Expense ${bill.number}` : 'One of the expenses'} is ${bill.status === 'void' ? 'deleted' : 'already paid'}.`)
    const [b] = await tx.update(bills).set({ markedPaidOn: input.on, markedPaidFrom: from.id, updatedAt: new Date() }).where(eq(bills.id, id)).returning()
    marked.push(b!)
  }
  return marked
}

/** Takes a payment back off a bill and reverses its entry in the books, with any fee it passed on to a client. */
export async function removeBillPayment(tx: Tx, paymentId: string, userId: string | null, reverseOn: string = firmToday()) {
  const [before] = await tx.select().from(billPayments).where(eq(billPayments.id, paymentId)).for('update').limit(1)
  if (!before) throw ledgerFail(404, 'Payment not found')
  await lockBill(tx, before.billId)
  const feeCosts = await tx.select({ id: expenses.id, invoiceId: expenses.invoiceId }).from(expenses).where(eq(expenses.billPaymentId, paymentId))
  if (feeCosts.some(c => c.invoiceId)) throw ledgerFail(409, 'The fee from this payment is on a client\'s invoice. Take it off the invoice first.')
  if (feeCosts.length) await tx.delete(expenses).where(inArray(expenses.id, feeCosts.map(c => c.id)))
  await tx.update(vendorPaymentOrders).set({ billPaymentId: null, updatedAt: new Date() }).where(eq(vendorPaymentOrders.billPaymentId, paymentId))
  await tx.delete(billPayments).where(eq(billPayments.id, paymentId))
  if (before.journalEntryId) await reverseEntry(tx, before.journalEntryId, { date: reverseOn, memo: 'Bill payment removed', userId })
  return { before, bill: await recalcBill(tx, before.billId) }
}

const balance = sql<number>`${bills.totalCents} - ${bills.paidCents}`.mapWith(Number)

/** Bills still owed, soonest due first. */
export async function openBills(db: Db | Tx): Promise<OpenBill[]> {
  return await db.select({
    id: bills.id, vendorId: bills.vendorId, vendor: contacts.displayName, number: bills.number, billedOn: bills.billedOn, dueOn: bills.dueOn, balanceCents: balance, markedPaidOn: bills.markedPaidOn, markedPaidFrom: bills.markedPaidFrom,
    currency: bills.currency, foreignTotal: bills.foreignTotal, paidCents: bills.paidCents
  }).from(bills).innerJoin(contacts, eq(contacts.id, bills.vendorId))
    .where(eq(bills.status, 'open'))
    .orderBy(sql`coalesce(${bills.dueOn}, ${bills.billedOn})`, asc(bills.createdAt)).limit(5000)
}

export async function listBills(db: Db | Tx, filter: { status: 'open' | 'waiting' | 'paid' | 'void' | 'all', vendorId?: string }, today: string) {
  const rows = await db.select({
    id: bills.id, vendorId: bills.vendorId, vendor: contacts.displayName, number: bills.number, billedOn: bills.billedOn, dueOn: bills.dueOn,
    memo: bills.memo, totalCents: bills.totalCents, paidCents: bills.paidCents, status: bills.status, markedPaidOn: bills.markedPaidOn,
    currency: bills.currency, foreignTotal: bills.foreignTotal, rate: bills.rate,
    descriptions: sql<string>`(select string_agg(nullif(l.description, ''), '; ' order by l.position) from bill_lines l where l.bill_id = ${bills.id})`,
    matters: sql<string | null>`(select string_agg(distinct m.title, ', ') from bill_lines l join matters m on m.id = l.matter_id where l.bill_id = ${bills.id})`,
    lastPaidOn: sql<string | null>`(select max(p.paid_on)::text from bill_payments p where p.bill_id = ${bills.id})`,
    accounts: sql<string>`(select string_agg(distinct a.name, ', ') from bill_lines l join ledger_accounts a on a.id = l.account_id where l.bill_id = ${bills.id})`,
    onMatter: sql<boolean>`exists (select 1 from bill_lines l where l.bill_id = ${bills.id} and l.matter_id is not null)`,
    scheduledOn: sql<string | null>`(select min(o.process_on)::text from vendor_payment_orders o where o.bill_id = ${bills.id} and o.status in ('scheduled', 'processing'))`
  }).from(bills).innerJoin(contacts, eq(contacts.id, bills.vendorId))
    .where(and(
      filter.status === 'all' ? undefined
      : filter.status === 'open' ? and(eq(bills.status, 'open'), isNull(bills.markedPaidOn))
        : filter.status === 'waiting' ? and(eq(bills.status, 'open'), isNotNull(bills.markedPaidOn))
          : eq(bills.status, filter.status as 'paid' | 'void'),
      filter.vendorId ? eq(bills.vendorId, filter.vendorId) : undefined
    ))
    .orderBy(filter.status === 'open' ? sql`coalesce(${bills.dueOn}, ${bills.billedOn})` : filter.status === 'waiting' ? asc(bills.markedPaidOn) : desc(bills.billedOn), desc(bills.createdAt)).limit(2000)

  const [t] = [...await db.execute<Record<string, string | number>>(sql`
    select
      coalesce(sum(total_cents - paid_cents) filter (where status = 'open' and marked_paid_on is null), 0) as open_cents,
      count(*) filter (where status = 'open' and marked_paid_on is null) as open_count,
      coalesce(sum(total_cents - paid_cents) filter (where status = 'open' and marked_paid_on is null and due_on < ${today}), 0) as overdue_cents,
      count(*) filter (where status = 'open' and marked_paid_on is null and due_on < ${today}) as overdue_count,
      coalesce(sum(total_cents - paid_cents) filter (where status = 'open' and marked_paid_on is null and due_on >= ${today} and due_on <= (${today}::date + 7)), 0) as soon_cents,
      count(*) filter (where status = 'open' and marked_paid_on is null and due_on >= ${today} and due_on <= (${today}::date + 7)) as soon_count,
      coalesce(sum(total_cents - paid_cents) filter (where status = 'open' and marked_paid_on is not null), 0) as waiting_cents,
      count(*) filter (where status = 'open' and marked_paid_on is not null) as waiting_count,
      count(*) filter (where status = 'open' and marked_paid_on < (${today}::date - ${WAITING_DAYS}::int)) as stale_count,
      (select coalesce(sum(p.amount_cents), 0) from bill_payments p where p.paid_on >= date_trunc('year', ${today}::date) and p.paid_on <= ${today}) as paid_year_cents
    from bills`)]
  const n = (k: string) => Number(t?.[k] ?? 0)
  return {
    rows,
    totals: {
      openCents: n('open_cents'), openCount: n('open_count'), overdueCents: n('overdue_cents'), overdueCount: n('overdue_count'),
      soonCents: n('soon_cents'), soonCount: n('soon_count'), paidYearCents: n('paid_year_cents'),
      waitingCents: n('waiting_cents'), waitingCount: n('waiting_count'), staleCount: n('stale_count')
    }
  }
}

export async function loadBill(db: Db | Tx, id: string) {
  const [bill] = await db.select({ bill: bills, vendor: contacts.displayName }).from(bills).innerJoin(contacts, eq(contacts.id, bills.vendorId)).where(eq(bills.id, id)).limit(1)
  if (!bill) throw ledgerFail(404, 'Bill not found')
  const lines = await db.select({
    id: billLines.id, accountId: billLines.accountId, account: ledgerAccounts.name, code: ledgerAccounts.code, description: billLines.description,
    amountCents: billLines.amountCents, matterId: billLines.matterId, matter: matters.title, expenseId: billLines.expenseId, foreignAmount: billLines.foreignAmount,
    invoiced: sql<boolean>`exists (select 1 from expenses e where e.id = ${billLines.expenseId} and e.invoice_id is not null)`
  }).from(billLines).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, billLines.accountId)).leftJoin(matters, eq(matters.id, billLines.matterId))
    .where(eq(billLines.billId, id)).orderBy(asc(billLines.position))
  const paid = await db.select({
    id: billPayments.id, paidOn: billPayments.paidOn, amountCents: billPayments.amountCents, reference: billPayments.reference,
    method: billPayments.method, feeCents: billPayments.feeCents, from: sql<string>`coalesce(${bankAccounts.name}, 'you, personally')`, paidPersonally: billPayments.paidPersonally, bankTransactionId: billPayments.bankTransactionId,
    /** The other bills the same payment covered, and the payment's whole amount. */
    together: sql<{ vendor: string, number: string | null }[] | null>`(select json_agg(json_build_object('vendor', c.display_name, 'number', ob.number) order by ob.billed_on) from bill_payments o join bills ob on ob.id = o.bill_id join contacts c on c.id = ob.vendor_id where o.payment_group = ${billPayments.paymentGroup} and o.id <> ${billPayments.id})`,
    groupCents: sql<number | null>`(select sum(o.amount_cents)::int from bill_payments o where o.payment_group = ${billPayments.paymentGroup})`,
    matched: sql<boolean>`exists (select 1 from bank_matches bm join journal_lines jl on jl.id = bm.journal_line_id where jl.entry_id = ${billPayments.journalEntryId})`
  }).from(billPayments).leftJoin(bankAccounts, eq(bankAccounts.id, billPayments.bankAccountId))
    .where(eq(billPayments.billId, id)).orderBy(asc(billPayments.paidOn), asc(billPayments.createdAt))
  const files = await db.select({ id: expenseFiles.id, fileName: expenseFiles.fileName, contentType: expenseFiles.contentType, sizeBytes: expenseFiles.sizeBytes })
    .from(expenseFiles).where(eq(expenseFiles.billId, id)).orderBy(asc(expenseFiles.createdAt))
  const extra = await db.select({ category: expenses.category, billable: expenses.billable, expenseId: expenses.id, clioId: expenses.clioId }).from(expenses)
    .where(inArray(expenses.id, lines.map(l => l.expenseId).filter((v): v is string => !!v).concat(['00000000-0000-0000-0000-000000000000'])))
  const byId = new Map(extra.map(e => [e.expenseId, e]))
  return {
    ...bill.bill, vendor: bill.vendor, payments: paid, files,
    lines: lines.map(l => ({ ...l, category: l.expenseId ? byId.get(l.expenseId)?.category ?? null : null, billable: l.expenseId ? byId.get(l.expenseId)?.billable ?? false : false, fromClio: !!l.expenseId && byId.get(l.expenseId)?.clioId != null }))
  }
}

/** Each vendor with what is owed to them now and what they were paid in a year. */
export async function vendorSummaries(db: Db | Tx, year: number, today: string) {
  const rows = [...await db.execute<Record<string, string | number | boolean | null>>(sql`
    select c.id, c.display_name as name, c.vendor_1099,
      count(b.id) filter (where b.status <> 'void') as bills,
      coalesce(sum(b.total_cents - b.paid_cents) filter (where b.status = 'open'), 0) as open_cents,
      coalesce(sum(b.total_cents - b.paid_cents) filter (where b.status = 'open' and b.due_on < ${today}), 0) as overdue_cents,
      coalesce(sum(b.total_cents) filter (where b.status <> 'void' and b.billed_on >= ${`${year}-01-01`} and b.billed_on <= ${`${year}-12-31`}), 0) as billed_cents,
      (select coalesce(sum(p.amount_cents), 0) from bill_payments p join bills pb on pb.id = p.bill_id
        where pb.vendor_id = c.id and p.paid_on >= ${`${year}-01-01`} and p.paid_on <= ${`${year}-12-31`}) as paid_cents,
      (select max(p.paid_on)::text from bill_payments p join bills pb on pb.id = p.bill_id where pb.vendor_id = c.id) as last_paid
    from contacts c join bills b on b.vendor_id = c.id
    group by c.id
    order by 5 desc, 8 desc, c.display_name`)]
  return rows.map(r => ({
    id: String(r.id), name: String(r.name), vendor1099: !!r.vendor_1099, bills: Number(r.bills),
    openCents: Number(r.open_cents), overdueCents: Number(r.overdue_cents), billedCents: Number(r.billed_cents), paidCents: Number(r.paid_cents),
    lastPaid: r.last_paid == null ? null : String(r.last_paid)
  }))
}

/** What the bill form chooses from: where a bill can be paid from. */
export async function billPaySources(db: Db | Tx) {
  return await db.select({ id: bankAccounts.id, name: bankAccounts.name, kind: bankAccounts.kind }).from(bankAccounts)
    .where(and(sql`${bankAccounts.kind} <> 'trust'`)).orderBy(asc(bankAccounts.kind), asc(bankAccounts.name))
}
