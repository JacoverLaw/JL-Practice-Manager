<script setup lang="ts">
import { formatCents, parseDollars } from '#shared/practice'
import { EXPENSE_CATEGORIES } from '#shared/time'
import { billState } from '#shared/bills'
import { BILL_STATUS_WORDS, PAY_METHOD_LABELS, PAY_METHODS, WISE_STATUS_WORDS, feeFor, type PaymentFees, type PayMethod } from '#shared/vendorPayments'
import type { ExpenseFileMeta, ExpenseScan } from '#shared/expenseFiles'
import { COUNTRY_ITEMS, VendorAddress, guessAddress } from '#shared/vendorAddress'
import { CURRENCY_ITEMS, formatForeign, parseForeign, toUsdCents } from '#shared/currency'

/**
 * One expense, wherever it is entered: a cost for a client's matter (hard or
 * soft) or a firm expense, paid or not paid yet. Behind the scenes a cost
 * paid to a vendor is kept as a vendor record (with its lines, payments and
 * BILL status) and, for a matter, a cost on that matter.
 */
interface Pick { id: string, label: string }
const props = defineProps<{
  /** The vendor expense to open, or null for a new one. */
  billId: string | null
  /** The matter a new expense starts on. */
  matterId?: string
  /** The vendor a new expense starts with. */
  vendorId?: string
  /** Open straight on the payment form. */
  paying?: boolean
  /** What a new expense starts as. */
  start?: 'client' | 'firm'
}>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ done: [message: string] }>()

interface FormData {
  today: string, sources: { id: string, name: string, kind: string }[], payees: Pick[], matters: Pick[]
  accounts: (Pick & { systemKey: string | null })[], advanceAccountId: string | null, absorbedAccountId: string | null, lastAccount: Record<string, string>
}
const lists = ref<FormData | null>(null)
const accounts = computed(() => lists.value?.accounts ?? [])
const vendors = computed(() => lists.value?.payees ?? [])
const matters = computed(() => lists.value?.matters ?? [])
const sources = computed(() => lists.value?.sources ?? [])
const now = computed(() => lists.value?.today ?? today())
const CATEGORIES = EXPENSE_CATEGORIES as readonly string[] as string[]
/** A matter, vendor or account added from a picker joins the lists, so the other parts of a split offer it too. */
function addTo(key: 'matters' | 'payees' | 'accounts', item: Pick) {
  const l = lists.value
  if (!l || l[key].some(x => x.id === item.id)) return
  if (key === 'accounts') l.accounts = [...l.accounts, { ...item, systemKey: null }]
  else l[key] = [...l[key], item]
}

interface Loaded {
  id: string, vendorId: string, vendor: string, number: string | null, billedOn: string, dueOn: string | null, memo: string | null
  totalCents: number, paidCents: number, status: string, billExternalId: string | null, markedPaidOn: string | null, markedPaidFrom: string | null
  currency: string, foreignTotal: string | null, rate: string | null
  files: ExpenseFileMeta[]
  lines: { id: string, accountId: string, account: string, code: string, description: string, amountCents: number, matterId: string | null, matter: string | null, invoiced: boolean, fromClio: boolean, billable: boolean, category: string | null, foreignAmount: string | null }[]
  payments: { id: string, paidOn: string, amountCents: number, reference: string | null, method: string | null, feeCents: number, from: string, paidPersonally: boolean, bankTransactionId: string | null, matched: boolean
    together: { vendor: string, number: string | null }[] | null, groupCents: number | null }[]
  orders: { id: string, provider: string, externalId: string, amountCents: number, feeCents: number, method: string, processOn: string, status: string, providerStatus: string | null, problem: string | null, billPaymentId: string | null, targetCurrency: string | null, targetAmount: string | null, rate: string | null }[]
}
/** One part of a split: a client cost on a matter, or a firm expense (optionally tied to a matter). */
interface Line { client: boolean, matterId: string | undefined, accountId: string | undefined, amount: string, description: string, category: string | undefined }
const bill = ref<Loaded | null>(null)
const editing = ref(false)
const form = reactive({
  kind: 'client' as 'client' | 'firm',
  cost: 'hard' as 'hard' | 'soft',
  matterId: undefined as string | undefined,
  vendorId: undefined as string | undefined,
  date: '',
  amount: '',
  category: undefined as string | undefined,
  description: '',
  accountId: undefined as string | undefined,
  number: '',
  dueOn: '',
  memo: '',
  paid: 'unpaid' as 'unpaid' | 'paid',
  paidOn: '',
  paidFrom: undefined as string | undefined,
  split: false,
  lines: [] as Line[],
  /** The currency of the vendor's invoice; the amounts are typed in it. */
  currency: 'USD',
  /** Dollars for one unit of it, while it is unpaid an estimate. */
  rate: ''
})
const files = ref<ExpenseFileMeta[]>([])
const accountChosen = ref(false)
const pay = reactive({ show: false, paidOn: '', amount: '', bankAccountId: undefined as string | undefined, reference: '', method: 'ach' as PayMethod, fee: '0.00', feeTouched: false, settle: false })
const busy = ref(false)
const loading = ref(false)
const error = ref('')
const confirmVoid = ref(false)

const PERSONAL = 'personal'
const paidFromItems = computed(() => [...sources.value.map(s => ({ label: s.name, value: s.id })), { label: 'Me, personally (the firm owes it back)', value: PERSONAL }])
const cents = (v: string) => parseDollars(v) ?? 0
const blankLine = (client = form.kind === 'client'): Line => ({ client, matterId: form.matterId, accountId: undefined, amount: '', description: '', category: undefined })
function startPay() {
  if (!bill.value) return
  const est = bill.value.currency !== 'USD' && bill.value.paidCents === 0
  // In another currency the dollars it cost are not known until the bank says: start empty, paying it in full.
  Object.assign(pay, { show: true, paidOn: bill.value.markedPaidOn ?? now.value, amount: est ? '' : ((bill.value.totalCents - bill.value.paidCents) / 100).toFixed(2), bankAccountId: bill.value.markedPaidFrom ?? sources.value[0]?.id, reference: '', method: est ? 'intl_wire' : 'ach', feeTouched: false, settle: est })
  suggestFee()
}

/** The account a firm expense starts on: the one last used for this vendor, else client costs paid when it is on a matter. */
function usualAccount(vendorId: string | undefined, onMatter: boolean) {
  const last = vendorId ? lists.value?.lastAccount[vendorId] : undefined
  if (last && accounts.value.some(a => a.id === last)) return last
  return onMatter ? lists.value?.absorbedAccountId ?? undefined : undefined
}
watch(() => [form.vendorId, form.matterId, form.kind], () => {
  if (form.kind === 'firm' && !accountChosen.value && !form.split) form.accountId = usualAccount(form.vendorId, !!form.matterId)
})
function lineMatter(l: Line) {
  if (!l.client && !l.accountId && l.matterId) l.accountId = lists.value?.absorbedAccountId ?? undefined
}
function startSplit() {
  form.split = true
  const first: Line = { client: form.kind === 'client', matterId: form.matterId, accountId: form.kind === 'firm' ? form.accountId : undefined, amount: form.amount, description: form.description, category: form.category }
  form.lines = [first, blankLine()]
}
function endSplit() {
  const first = form.lines[0]
  form.split = false
  if (first) Object.assign(form, { kind: first.client ? 'client' : 'firm', matterId: first.matterId, accountId: first.accountId, amount: foreign.value ? String(foreignSum.value) : (total.value / 100).toFixed(2), description: first.description, category: first.category })
}
const soft = computed(() => !form.split && form.kind === 'client' && form.cost === 'soft')
// ── Another currency ─────────────────────────────────────────────────────
/** Entered in the vendor's own currency: the books get dollars at the rate, set for real when it is paid. */
const foreign = computed(() => !soft.value && form.currency !== 'USD')
const rateNum = computed(() => Number(String(form.rate).replace(/[^0-9.]/g, '')) || 0)
/** An amount as typed, in dollar cents (in another currency, at the rate). */
const usdOf = (v: string) => foreign.value ? toUsdCents(parseForeign(v, form.currency) ?? 0, rateNum.value) : cents(v)
const total = computed(() => form.split ? form.lines.reduce((n, l) => n + usdOf(l.amount), 0) : usdOf(form.amount))
const foreignSum = computed(() => (form.split ? form.lines.map(l => l.amount) : [form.amount]).reduce((n, v) => n + (parseForeign(v, form.currency) ?? 0), 0))
const rate = reactive({ loading: false, source: '' as string, at: '' as string })
/** Fills in today's rate from Wise, when Wise is connected; otherwise it is typed. */
async function fetchRate() {
  if (form.currency === 'USD') return
  rate.loading = true
  try {
    const r = await $fetch<{ rate: number | null, at: string | null, source: string | null }>('/api/wise/rate', { query: { currency: form.currency } })
    if (r.rate) {
      form.rate = String(r.rate)
      Object.assign(rate, { source: r.source ?? '', at: r.at ?? '' })
    }
    else Object.assign(rate, { source: '', at: '' })
  }
  catch {
    rate.source = ''
  }
  finally {
    rate.loading = false
  }
}
/** Switching currency keeps the amounts as typed, and asks for the new rate. */
function changeCurrency(code: string | undefined) {
  form.currency = code || 'USD'
  form.rate = ''
  rate.source = ''
  if (form.currency !== 'USD') fetchRate()
}
const fmtForeign = (v: number | string | null | undefined, code = bill.value?.currency ?? form.currency) => formatForeign(v, code)
/** The bill's dollars are still an estimate: in another currency with nothing paid on it. */
const estimate = computed(() => !!bill.value && bill.value.currency !== 'USD' && bill.value.paidCents === 0 && bill.value.status === 'open')

function applyScan(r: ExpenseScan) {
  const notes: string[] = []
  if (r.incurredOn) form.date = r.incurredOn
  if (r.amountCents && !form.split) form.amount = (r.amountCents / 100).toFixed(2)
  if (r.foreignCurrency && r.foreignAmount && !form.split && /^[A-Z]{3}$/.test(r.foreignCurrency)) {
    changeCurrency(r.foreignCurrency)
    form.amount = String(r.foreignAmount)
    notes.push(`The invoice is in ${r.foreignCurrency}: ${formatForeign(r.foreignAmount, r.foreignCurrency)}. The dollars are an estimate at the exchange rate until it is paid; paying it sets what it cost.`)
  }
  if (r.description && !form.split) form.description = r.description
  if (r.category && !form.split) form.category = r.category
  if (r.vendorId) form.vendorId = r.vendorId
  else if (r.vendorName) notes.push(`The vendor, ${r.vendorName}, is not in your contacts. Add them under Contacts, then choose them as Paid to.`)
  if (r.invoiceNumber) form.number = r.invoiceNumber
  if (r.dueOn) form.dueOn = r.dueOn
  if (r.alreadyPaid === true) {
    form.paid = 'paid'
    notes.push('The document shows it has been paid, so Paid is chosen. Say what it was paid from.')
  }
  else if (r.alreadyPaid === false) {
    form.paid = 'unpaid'
    notes.push('It asks for payment, so Not paid yet is chosen.')
  }
  return notes
}

// ── Fees ─────────────────────────────────────────────────────────────────
const fees = ref<PaymentFees | null>(null)
/** The bank's usual charge for the method chosen; a card payment has none. Changing the fee by hand stops this. */
function suggestFee() {
  if (pay.feeTouched) return
  const from = sources.value.find(s => s.id === pay.bankAccountId)
  const rule = from?.kind === 'checking' ? fees.value?.bank[pay.method] : undefined
  pay.fee = (feeFor(rule, cents(pay.amount)) / 100).toFixed(2)
}
watch(() => [pay.method, pay.bankAccountId, pay.amount], suggestFee)
const methodItems = PAY_METHODS.map(m => ({ label: PAY_METHOD_LABELS[m], value: m }))
const methodLabel = (m: string | null) => m ? PAY_METHOD_LABELS[m as PayMethod] ?? m : null
/** What is still owed once the payments already sent to BILL go out. */
const unsent = computed(() => bill.value ? balance.value - bill.value.orders.filter(o => ['scheduled', 'processing'].includes(o.status)).reduce((n, o) => n + o.amountCents, 0) : 0)
const onMatter = computed(() => !!bill.value?.lines.some(l => l.matterId))

// ── Paying through BILL ──────────────────────────────────────────────────
interface BillVendor { id: string, name: string, email: string | null, currency: string, country: string | null, bankAccountStatus: string | null, payBy: string | null }
interface BillPayInfo {
  connected: boolean, ready?: boolean, trustedUntil?: string | null, environment?: string
  contact?: { id: string, name: string, email: string | null, address: string | null }
  vendor?: BillVendor | null
  options?: { available: boolean, reason: string | null, processDate: string | null, deliveryDate: string | null, feeCents: number | null } | null
}
const bp = reactive({ show: false, loading: false, info: null as BillPayInfo | null, amount: '', processOn: '', search: '', found: [] as BillVendor[], creating: false,
  vendor: { name: '', email: '', line1: '', line2: '', city: '', state: '', zip: '', country: '' }, badField: '' })
const billConnected = ref(false)
async function loadBillPay() {
  if (!bill.value) return
  bp.loading = true
  try {
    bp.info = await $fetch<BillPayInfo>(`/api/bills/${bill.value.id}/bill-pay`)
    billConnected.value = bp.info.connected
    if (bp.info.options?.processDate) bp.processOn = bp.info.options.processDate.slice(0, 10)
  }
  catch (e) {
    fail(e)
  }
  finally {
    bp.loading = false
  }
}
async function startBillPay() {
  if (!bill.value) return
  Object.assign(bp, { show: true, amount: (unsent.value / 100).toFixed(2), processOn: now.value, search: bill.value.vendor, found: [], creating: false })
  const c = bp.info?.contact
  // The contact's address fills in what it can, in the US or abroad; the rest is left blank to fill in.
  Object.assign(bp.vendor, { name: bill.value.vendor, email: c?.email?.split(/[,;\s]+/)[0] ?? '' }, guessAddress(c?.address))
  bp.badField = ''
  await loadBillPay()
  if (bp.info && !bp.info.vendor) await searchVendors()
}
async function searchVendors() {
  try {
    bp.found = (await $fetch<{ vendors: BillVendor[] }>('/api/bill-pay/vendors', { query: { q: bp.search } })).vendors
  }
  catch (e) {
    fail(e)
  }
}
async function linkVendor(body: Record<string, unknown>) {
  busy.value = true
  error.value = ''
  try {
    await $fetch('/api/bill-pay/vendors', { method: 'POST', body: { contactId: bill.value!.vendorId, ...body } })
    emit('done', 'Vendor linked to BILL')
    await loadBillPay()
  }
  catch (e) {
    fail(e)
  }
  finally {
    busy.value = false
  }
}
/** Wording for state and postal code follows the country. */
const regionLabel = computed(() => bp.vendor.country === 'US' ? 'State (IL)' : bp.vendor.country === 'CA' ? 'Province (ON)' : 'State or region (optional)')
const zipLabel = computed(() => bp.vendor.country === 'US' ? 'ZIP' : bp.vendor.country === 'CA' ? 'Postal code' : 'Postal code (optional)')
function createVendor() {
  // Checked here first, so the field at fault is named and outlined.
  const check = VendorAddress.safeParse(bp.vendor)
  if (!check.success) {
    bp.badField = String(check.error.issues[0]?.path.at(-1) ?? '')
    return void (error.value = check.error.issues[0]?.message ?? 'Check the address')
  }
  bp.badField = ''
  return linkVendor({ create: check.data })
}
async function sendToBill() {
  const method = bp.info?.vendor?.payBy?.toUpperCase().includes('CHECK') ? 'check' : bp.info?.vendor?.country && bp.info.vendor.country !== 'US' ? 'intl_wire' : 'ach'
  if (await run(() => $fetch(`/api/bills/${bill.value!.id}/bill-pay`, { method: 'POST', body: { amountCents: cents(bp.amount), processOn: bp.processOn, method } }), 'Payment sent to BILL')) bp.show = false
}
/** Puts the bill into BILL without paying it, to be reviewed and paid there. */
async function addToBillOnly() {
  if (await run(() => $fetch(`/api/bills/${bill.value!.id}/bill-send`, { method: 'POST' }), 'Bill added to BILL. Review and pay it there.')) bp.show = false
}
const cancelOrder = (o: { id: string, provider: string }) => run(() => $fetch(`/api/vendor-payments/${o.id}/cancel`, { method: 'POST' }), o.provider === 'wise' ? 'Transfer cancelled at Wise' : 'Payment cancelled at BILL')
const checking = ref(false)
async function checkBill() {
  checking.value = true
  try {
    const r = await $fetch<{ recorded: string[], found?: string[], problems: string[] }>('/api/vendor-payments/sync', { method: 'POST' })
    emit('done', r.recorded.length ? 'The payment has gone out; it is recorded on the bill' : r.found?.length ? 'Found a payment scheduled at BILL' : r.problems[0] ?? `Checked with ${through.value || 'BILL'}`)
    await load()
  }
  catch (e) {
    fail(e)
  }
  finally {
    checking.value = false
  }
}
const orderWords = (o: { provider: string, status: string, providerStatus: string | null }) =>
  o.status === 'canceled' ? 'Cancelled' : o.status === 'failed' ? 'Failed' : (o.provider === 'wise' ? WISE_STATUS_WORDS : BILL_STATUS_WORDS)[o.providerStatus ?? ''] ?? (o.providerStatus ? o.providerStatus.toLowerCase().replace(/_/g, ' ') : 'Scheduled')
/** Who the payments on this expense went through, for the heading over them. */
const through = computed(() => {
  const names = [...new Set((bill.value?.orders ?? []).map(o => o.provider === 'wise' ? 'Wise' : 'BILL'))]
  if (bill.value?.billExternalId && !names.includes('BILL')) names.push('BILL')
  return names.join(' and ')
})

// ── Paying through Wise ──────────────────────────────────────────────────
interface WiseRecipient { id: string, name: string, currency: string, country: string | null, summary: string | null }
interface WisePayInfo { connected: boolean, ready?: boolean, environment?: string, contact?: { id: string, name: string }, recipient?: WiseRecipient | null, balanceCents?: number | null }
interface WiseQuote { id: string, amountCents: number, feeCents: number, totalCents: number, targetCurrency: string, targetAmount: number, rate: number, expiresAt: string | null }
const wp = reactive({ show: false, loading: false, info: null as WisePayInfo | null, search: '', found: [] as WiseRecipient[], amount: '', quote: null as WiseQuote | null, quoting: false, matchBill: true })
const wiseConnected = ref(false)
const wiseForeign = computed(() => !!wp.info?.recipient && wp.info.recipient.currency !== 'USD')
async function loadWisePay() {
  if (!bill.value) return
  wp.loading = true
  try {
    wp.info = await $fetch<WisePayInfo>(`/api/bills/${bill.value.id}/wise-pay`)
    if (wp.info.recipient && !wiseForeign.value) wp.amount = (unsent.value / 100).toFixed(2)
    // Entered in the recipient's currency and nothing paid yet: pay what the invoice says.
    else if (wp.info.recipient && bill.value.currency === wp.info.recipient.currency && bill.value.foreignTotal && estimate.value) wp.amount = String(Number(bill.value.foreignTotal))
  }
  catch (e) {
    fail(e)
  }
  finally {
    wp.loading = false
  }
}
async function startWisePay() {
  if (!bill.value) return
  Object.assign(wp, { show: true, search: bill.value.vendor, found: [], amount: '', quote: null, matchBill: true })
  await loadWisePay()
  if (wp.info?.ready && !wp.info.recipient) await searchRecipients()
}
async function searchRecipients() {
  try {
    wp.found = (await $fetch<{ recipients: WiseRecipient[] }>('/api/wise/recipients', { query: { q: wp.search } })).recipients
  }
  catch (e) {
    fail(e)
  }
}
/** Picks another of the vendor's Wise recipients, such as their account in the invoice's currency. */
async function otherRecipient() {
  if (!wp.info) return
  wp.info = { ...wp.info, recipient: null }
  wp.search = bill.value?.vendor ?? ''
  await searchRecipients()
}
async function linkRecipient(recipientId: string) {
  busy.value = true
  error.value = ''
  try {
    await $fetch('/api/wise/recipients', { method: 'POST', body: { contactId: bill.value!.vendorId, recipientId } })
    emit('done', 'Vendor linked to their Wise recipient')
    wp.found = []
    await loadWisePay()
  }
  catch (e) {
    fail(e)
  }
  finally {
    busy.value = false
  }
}
/** A number as typed on a foreign invoice: commas as thousands, a dot for decimals. */
const typed = (v: string) => Number(String(v).replace(/[^0-9.]/g, ''))
async function getQuote() {
  error.value = ''
  wp.quote = null
  const amount = typed(wp.amount)
  if (!(amount > 0)) return void (error.value = wiseForeign.value ? `Enter the amount in ${wp.info?.recipient?.currency} from their invoice` : 'Enter the amount')
  wp.quoting = true
  try {
    wp.quote = await $fetch<WiseQuote>(`/api/bills/${bill.value!.id}/wise-quote`, { method: 'POST', body: wiseForeign.value ? { targetAmount: amount } : { amountCents: cents(wp.amount) } })
  }
  catch (e) {
    fail(e)
  }
  finally {
    wp.quoting = false
  }
}
watch(() => wp.amount, () => wp.quote = null)
/** How far the dollars Wise charges are from what is left on the expense. */
const wiseGap = computed(() => wp.quote ? wp.quote.amountCents - unsent.value : 0)
async function sendWise() {
  if (!wp.quote) return
  if (await run(() => $fetch(`/api/bills/${bill.value!.id}/wise-pay`, { method: 'POST', body: { quoteId: wp.quote!.id, matchBill: wp.matchBill } }), 'Paid through Wise')) wp.show = false
}
const money = (amount: number, currency: string) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount)
const orderColor = (o: { status: string, problem: string | null }) => o.problem || o.status === 'failed' ? 'error' as const : o.status === 'paid' ? 'success' as const : o.status === 'canceled' ? 'neutral' as const : 'info' as const
function fill(b: Loaded) {
  const single = b.lines.length === 1 ? b.lines[0]! : null
  const advance = lists.value?.advanceAccountId
  const asLine = (l: Loaded['lines'][number]): Line => ({
    client: !!l.matterId && l.billable && l.accountId === advance, matterId: l.matterId ?? undefined,
    accountId: l.billable && l.accountId === advance ? undefined : l.accountId, amount: b.currency !== 'USD' && l.foreignAmount != null ? String(Number(l.foreignAmount)) : (l.amountCents / 100).toFixed(2), description: l.description, category: l.category ?? undefined
  })
  const first = single ? asLine(single) : null
  Object.assign(form, {
    kind: first ? (first.client ? 'client' : 'firm') : 'firm', cost: 'hard',
    matterId: first?.matterId, vendorId: b.vendorId, date: b.billedOn, amount: first?.amount ?? '', category: first?.category, description: first?.description ?? '',
    accountId: first?.accountId, number: b.number ?? '', dueOn: b.dueOn ?? '', memo: b.memo ?? '',
    paid: b.markedPaidOn ? 'paid' : 'unpaid', paidOn: b.markedPaidOn ?? now.value, paidFrom: b.markedPaidFrom ?? sources.value[0]?.id,
    split: !single, lines: single ? [] : b.lines.map(asLine), currency: b.currency, rate: b.rate == null ? '' : String(Number(b.rate))
  })
  Object.assign(rate, { source: '', at: '' })
  files.value = [...b.files]
  accountChosen.value = true
}
async function load() {
  if (!props.billId) return
  loading.value = true
  try {
    bill.value = await $fetch<Loaded>(`/api/bills/${props.billId}`)
    fill(bill.value)
  }
  finally {
    loading.value = false
  }
}
// Immediate, because the New button mounts this already open.
watch(open, async (on) => {
  if (!on) return
  error.value = ''
  confirmVoid.value = false
  pay.show = false
  bp.show = false
  wp.show = false
  bill.value = null
  if (!fees.value) $fetch<PaymentFees>('/api/settings/payment-fees').then(f => fees.value = f).catch(() => {})
  loading.value = true
  try {
    lists.value = await $fetch<FormData>('/api/bills/form')
  }
  catch (e) {
    fail(e)
  }
  finally {
    loading.value = false
  }
  if (props.billId) {
    editing.value = false
    await load()
    if (props.paying && bill.value && (bill.value as Loaded).status === 'open') startPay()
    // Whether "Pay with BILL" is offered; quietly off when BILL is not set up.
    $fetch<{ connected: boolean }>('/api/integrations/bill').then(r => billConnected.value = r.connected).catch(() => billConnected.value = false)
    $fetch<{ connected: boolean }>('/api/wise/status').then(r => wiseConnected.value = r.connected).catch(() => wiseConnected.value = false)
  }
  else {
    editing.value = true
    accountChosen.value = false
    files.value = []
    const kind = props.start ?? (props.matterId ? 'client' : 'firm')
    Object.assign(form, {
      kind, cost: 'hard', matterId: props.matterId, vendorId: props.vendorId, date: now.value, amount: '', category: undefined, description: '',
      accountId: kind === 'firm' ? usualAccount(props.vendorId, !!props.matterId) : undefined, number: '', dueOn: '', memo: '',
      paid: 'unpaid', paidOn: now.value, paidFrom: sources.value[0]?.id, split: false, lines: [], currency: 'USD', rate: ''
    })
    Object.assign(rate, { source: '', at: '' })
  }
}, { immediate: true })

const balance = computed(() => bill.value ? bill.value.totalCents - bill.value.paidCents : 0)
const state = computed(() => bill.value ? billState(bill.value, now.value) : null)
const canChange = computed(() => !!bill.value && bill.value.status === 'open' && bill.value.paidCents === 0)
const markedFrom = computed(() => sources.value.find(s => s.id === bill.value?.markedPaidFrom)?.name ?? 'the bank')

const fail = (e: any) => error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save this'
async function run(work: () => Promise<unknown>, message: string, close = false) {
  busy.value = true
  error.value = ''
  try {
    await work()
    emit('done', message)
    if (close) open.value = false
    else await load()
    return true
  }
  catch (e) {
    fail(e)
    return false
  }
  finally {
    busy.value = false
  }
}

/** A soft cost is the firm's own overhead passed on: no vendor, nothing to pay. */
async function saveSoft() {
  if (!form.matterId) return void (error.value = 'Choose the matter')
  if (!cents(form.amount)) return void (error.value = 'Enter an amount')
  await run(() => $fetch('/api/expenses', {
    method: 'POST',
    body: { matterId: form.matterId, incurredOn: form.date, amountCents: cents(form.amount), description: form.description, category: form.category ?? null, kind: 'soft', billable: true, vendorId: null, fileIds: files.value.map(f => f.id) }
  }), 'Expense added', true)
}

function toLine(l: { client: boolean, matterId?: string, accountId?: string, amount: string, description: string, category?: string }) {
  const advance = lists.value?.advanceAccountId
  return l.client
    ? { accountId: advance, matterId: l.matterId ?? null, billable: true, category: l.category ?? null, description: l.description, amountCents: usdOf(l.amount), foreignAmount: foreign.value ? parseForeign(l.amount, form.currency) : null }
    : { accountId: l.accountId, matterId: l.matterId ?? null, billable: false, category: l.matterId ? l.category ?? null : null, description: l.description, amountCents: usdOf(l.amount), foreignAmount: foreign.value ? parseForeign(l.amount, form.currency) : null }
}

async function save() {
  error.value = ''
  if (soft.value) return saveSoft()
  if (!form.vendorId) return void (error.value = 'Choose who it was paid to')
  const lines = form.split ? form.lines.map(toLine) : [toLine({ client: form.kind === 'client', matterId: form.matterId, accountId: form.accountId, amount: form.amount, description: form.description, category: form.category })]
  if (lines.some(l => l.billable && !l.matterId)) return void (error.value = 'Choose the matter for each client cost')
  if (lines.some(l => !l.accountId)) return void (error.value = 'Choose an account for each firm expense')
  if (lines.some(l => l.amountCents <= 0)) return void (error.value = form.split ? 'Enter an amount for every part' : 'Enter an amount')
  if (form.paid === 'paid' && !form.paidFrom) return void (error.value = 'Choose what it was paid from')
  if (foreign.value && !(rateNum.value > 0)) return void (error.value = `Enter the exchange rate: dollars for 1 ${form.currency}`)
  const body = {
    currency: foreign.value ? form.currency : 'USD', rate: foreign.value ? rateNum.value : null,
    vendorId: form.vendorId, number: form.number || null, billedOn: form.date, dueOn: form.paid === 'unpaid' ? form.dueOn || null : null, memo: form.memo || null, lines,
    paid: form.paid === 'paid' ? { on: form.paidOn, from: form.paidFrom === PERSONAL ? null : form.paidFrom } : null,
    fileIds: bill.value ? [] : files.value.map(f => f.id)
  }
  const id = bill.value?.id
  let problem = ''
  const saved = await run(async () => {
    const r = await (id ? $fetch<{ billProblem?: string }>(`/api/bills/${id}` as string, { method: 'PUT', body }) : $fetch('/api/bills', { method: 'POST', body }))
    problem = (r as { billProblem?: string })?.billProblem ?? ''
  }, id ? (bill.value?.billExternalId ? 'Expense saved, and updated at BILL' : 'Expense saved') : 'Expense added', !id)
  if (saved) editing.value = false
  if (problem) error.value = problem
}
async function recordPayment() {
  if (!pay.bankAccountId) return void (error.value = 'Choose what it was paid from')
  if (!cents(pay.amount)) return void (error.value = estimate.value ? 'Enter the dollars that left the bank for it' : 'Enter the amount')
  const personal = pay.bankAccountId === PERSONAL
  if (await run(() => $fetch(`/api/bills/${bill.value!.id}/payments`, {
    method: 'POST', body: { paidOn: pay.paidOn, amountCents: cents(pay.amount), bankAccountId: personal ? null : pay.bankAccountId, reference: pay.reference || null, method: personal ? null : pay.method, feeCents: personal ? 0 : cents(pay.fee), settle: estimate.value && pay.settle }
  }), 'Payment recorded')) pay.show = false
}
const removePayment = (id: string) => run(() => $fetch(`/api/bill-payments/${id}`, { method: 'DELETE' }), 'Payment removed')
const voidBill = () => run(() => $fetch(`/api/bills/${bill.value!.id}/void`, { method: 'POST' }), 'Expense deleted', true)

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string | null) => d ? day.format(new Date(`${d}T00:00:00Z`)) : ''
</script>

<template>
  <UModal
    v-model:open="open"
    :title="bill ? `Expense from ${bill.vendor}` : billId ? 'Expense' : 'New expense'"
    :description="bill ? [bill.number ? `Their invoice ${bill.number}` : null, `Dated ${date(bill.billedOn)}`, bill.dueOn && bill.status === 'open' && !bill.markedPaidOn ? `due ${date(bill.dueOn)}` : null].filter(Boolean).join(' · ') : 'A cost for a client\'s matter, or the firm\'s own.'"
    :ui="{ content: 'sm:max-w-3xl' }"
  >
    <template #body>
      <div v-if="loading && !bill && !editing" class="py-10 text-center text-muted text-sm">
        Loading
      </div>

      <form v-else-if="editing" class="space-y-4" @submit.prevent="save">
        <ExpenseFiles v-model="files" v-model:error="error" :owner="bill ? { billId: bill.id } : null" :apply="applyScan" :auto-scan="!bill && !form.amount" />

        <URadioGroup
          v-if="!form.split"
          v-model="form.kind"
          :items="[{ label: 'Client cost', value: 'client', description: 'For a client\'s matter; the client repays it.' }, { label: 'Firm expense', value: 'firm', description: 'The firm\'s own cost, such as rent or software.' }]"
          variant="card" orientation="horizontal" :ui="{ fieldset: 'grid grid-cols-2 gap-2', item: 'w-full' }"
        />

        <div v-if="!form.split" class="grid sm:grid-cols-2 gap-3">
          <UFormField :label="form.kind === 'client' ? 'Matter' : 'Matter'" :hint="form.kind === 'firm' ? 'Optional, not billed' : undefined" :required="form.kind === 'client'" class="sm:col-span-2">
            <PickOrAdd v-model="form.matterId" kind="matter" :items="matters" @created="addTo('matters', $event)" placeholder="Choose a matter" icon="i-lucide-briefcase" :clear="form.kind === 'firm'" virtualize class="w-full" />
          </UFormField>
          <URadioGroup
            v-if="form.kind === 'client'"
            v-model="form.cost"
            :items="[{ label: 'Hard cost', value: 'hard', description: 'Paid to someone else, such as a filing fee.' }, { label: 'Soft cost', value: 'soft', description: 'Firm overhead passed on, such as copies.' }]"
            variant="card" orientation="horizontal" :disabled="!!bill" class="sm:col-span-2" :ui="{ fieldset: 'grid grid-cols-2 gap-2', item: 'w-full' }"
          />
        </div>

        <div class="grid sm:grid-cols-2 gap-3">
          <UFormField v-if="!soft" label="Paid to" required>
            <PickOrAdd v-model="form.vendorId" kind="vendor" :items="vendors" @created="addTo('payees', $event)" placeholder="Search your contacts" virtualize class="w-full" />
          </UFormField>
          <UFormField label="Date">
            <UInput v-model="form.date" type="date" class="w-full" />
          </UFormField>
          <UFormField v-if="!form.split" :label="foreign ? `Amount in ${form.currency}` : 'Amount'" :help="foreign && total > 0 ? `About ${formatCents(total)} in the books until it is paid` : undefined">
            <div class="flex gap-2">
              <UInput v-if="foreign" v-model="form.amount" inputmode="decimal" placeholder="0" class="flex-1 min-w-0" />
              <UInput v-else v-model="form.amount" inputmode="decimal" placeholder="0.00" class="flex-1 min-w-0">
                <template #leading>
                  <span class="text-muted">$</span>
                </template>
              </UInput>
              <USelectMenu
                v-if="!soft" :model-value="form.currency" :items="CURRENCY_ITEMS" value-key="value" :search-input="{ placeholder: 'Currency' }" class="w-24"
                :ui="{ content: 'min-w-60' }" aria-label="Currency" @update:model-value="changeCurrency"
              >
                <template #default>
                  {{ form.currency }}
                </template>
              </USelectMenu>
            </div>
          </UFormField>
          <UFormField v-if="foreign" :label="`Exchange rate, dollars for 1 ${form.currency}`" :help="rate.source ? `Today's rate from ${rate.source}. Paying it sets what it actually cost.` : 'An estimate. Paying it sets what it actually cost.'">
            <div class="flex gap-2">
              <UInput v-model="form.rate" inputmode="decimal" placeholder="0.0066" class="flex-1 min-w-0" />
              <UButton color="neutral" variant="ghost" icon="i-lucide-refresh-cw" :loading="rate.loading" title="Get today's rate from Wise" aria-label="Get today's rate from Wise" @click="fetchRate" />
            </div>
          </UFormField>
          <UFormField v-if="!soft" label="Their invoice or receipt number" hint="Optional">
            <UInput v-model="form.number" class="w-full" />
          </UFormField>
          <UFormField v-if="!form.split && form.kind === 'firm'" label="Account in the books" required>
            <PickOrAdd v-model="form.accountId" kind="account" :items="accounts" @created="addTo('accounts', $event)" placeholder="Choose an account" virtualize class="w-full" @update:model-value="accountChosen = true" />
          </UFormField>
          <UFormField v-if="!form.split && (form.kind === 'client' || form.matterId)" label="Category">
            <USelectMenu v-model="form.category" :items="CATEGORIES" placeholder="Choose" clear class="w-full" />
          </UFormField>
          <UFormField v-if="!form.split" :label="form.kind === 'client' ? 'Description (on the client\'s invoice)' : 'Description'" class="sm:col-span-2">
            <UTextarea v-model="form.description" :rows="2" autoresize class="w-full" />
          </UFormField>
        </div>

        <div v-if="form.split" class="space-y-2">
          <div class="flex items-center gap-2 text-sm font-medium">
            <span class="flex-1">Split into parts<span v-if="foreign" class="text-muted font-normal">, amounts in {{ form.currency }}</span></span>
            <USelectMenu :model-value="form.currency" :items="CURRENCY_ITEMS" value-key="value" :search-input="{ placeholder: 'Currency' }" size="xs" class="w-20" :ui="{ content: 'min-w-60' }" aria-label="Currency" @update:model-value="changeCurrency">
              <template #default>
                {{ form.currency }}
              </template>
            </USelectMenu>
            <UButton color="neutral" variant="ghost" size="xs" label="One amount" :disabled="form.lines.length > 1" title="Remove parts until one is left" @click="endSplit" />
          </div>
          <div v-for="(l, i) in form.lines" :key="i" class="rounded-md border border-default p-2 space-y-2">
            <div class="grid grid-cols-[9rem_1fr_8rem_2rem] gap-2 items-center">
              <USelect v-model="l.client" :items="[{ label: 'Client cost', value: true }, { label: 'Firm expense', value: false }]" size="sm" :aria-label="`Kind, part ${i + 1}`" />
              <PickOrAdd v-model="l.matterId" kind="matter" :items="matters" @created="addTo('matters', $event)" :placeholder="l.client ? 'Choose the matter' : 'Matter (optional)'" icon="i-lucide-briefcase" size="sm" clear virtualize class="w-full" :aria-label="`Matter, part ${i + 1}`" @update:model-value="lineMatter(l)" />
              <UInput v-model="l.amount" inputmode="decimal" :placeholder="foreign ? form.currency : '0.00'" size="sm" :ui="{ base: 'text-right' }" :aria-label="`Amount, part ${i + 1}`" />
              <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="xs" :disabled="form.lines.length === 1" aria-label="Remove part" @click="form.lines.splice(i, 1)" />
            </div>
            <div class="grid sm:grid-cols-2 gap-2">
              <UInput v-model="l.description" placeholder="Description" size="sm" class="w-full" :aria-label="`Description, part ${i + 1}`" />
              <PickOrAdd v-if="!l.client" v-model="l.accountId" kind="account" :items="accounts" @created="addTo('accounts', $event)" placeholder="Account in the books" size="sm" virtualize class="w-full" :aria-label="`Account, part ${i + 1}`" />
              <USelectMenu v-else v-model="l.category" :items="CATEGORIES" placeholder="Category" size="sm" clear class="w-full" :aria-label="`Category, part ${i + 1}`" />
            </div>
          </div>
          <div class="flex items-center gap-3 text-sm">
            <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-plus" label="Add a part" @click="form.lines.push(blankLine())" />
            <span class="flex-1" />
            <span class="text-muted">Total</span>
            <span v-if="foreign" class="font-semibold tabular-nums">{{ fmtForeign(foreignSum) }} <span class="text-muted font-normal">about {{ formatCents(total) }}</span></span>
            <span v-else class="font-semibold tabular-nums">{{ formatCents(total) }}</span>
          </div>
          <div v-if="foreign" class="grid sm:grid-cols-2 gap-3">
            <UFormField :label="`Exchange rate, dollars for 1 ${form.currency}`" :help="rate.source ? `Today's rate from ${rate.source}. Paying it sets what it actually cost.` : 'An estimate. Paying it sets what it actually cost.'">
              <div class="flex gap-2">
                <UInput v-model="form.rate" inputmode="decimal" placeholder="0.0066" class="flex-1 min-w-0" />
                <UButton color="neutral" variant="ghost" icon="i-lucide-refresh-cw" :loading="rate.loading" title="Get today's rate from Wise" aria-label="Get today's rate from Wise" @click="fetchRate" />
              </div>
            </UFormField>
          </div>
        </div>
        <UButton v-else-if="!soft" color="neutral" variant="link" size="xs" icon="i-lucide-split" label="Split across matters or accounts" class="px-0" @click="startSplit" />

        <div v-if="!soft" class="rounded-md border border-default p-3 space-y-3">
          <URadioGroup v-model="form.paid" :items="[{ label: 'Not paid yet', value: 'unpaid' }, { label: 'Paid', value: 'paid' }]" orientation="horizontal" />
          <div v-if="form.paid === 'unpaid'" class="grid sm:grid-cols-2 gap-3">
            <UFormField label="Due" hint="Optional">
              <UInput v-model="form.dueOn" type="date" class="w-full" />
            </UFormField>
            <p class="text-xs text-muted self-end pb-2">
              It goes in Accounts payable until it is paid.
            </p>
          </div>
          <div v-else class="grid sm:grid-cols-2 gap-3">
            <UFormField label="Paid on">
              <UInput v-model="form.paidOn" type="date" :max="now" class="w-full" />
            </UFormField>
            <UFormField label="Paid from">
              <USelect v-model="form.paidFrom" :items="paidFromItems" class="w-full" />
            </UFormField>
            <p class="text-xs text-muted sm:col-span-2">
              <template v-if="form.paidFrom === PERSONAL">
                It goes into the books now, as owed back to you.
              </template>
              <template v-else>
                Nothing goes into the books yet. When the charge shows up on the Bank tab, it is offered there, and matching it puts it in the books.
              </template>
            </p>
          </div>
        </div>

        <UFormField v-if="!soft" label="Internal note" hint="Optional, never shown to a client">
          <UTextarea v-model="form.memo" :rows="1" autoresize class="w-full" />
        </UFormField>
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <div class="flex items-center justify-end gap-2">
          <span v-if="form.split" class="text-sm text-muted mr-auto">Total {{ foreign ? `${fmtForeign(foreignSum)}, about ${formatCents(total)}` : formatCents(total) }}</span>
          <UButton color="neutral" variant="ghost" label="Cancel" @click="bill ? (editing = false, fill(bill)) : open = false" />
          <UButton type="submit" :label="bill ? 'Save changes' : 'Add expense'" :loading="busy" :disabled="total <= 0" />
        </div>
      </form>

      <div v-else-if="bill" class="space-y-5">
        <div class="grid grid-cols-3 gap-3">
          <div class="rounded-lg border border-default px-4 py-3">
            <div class="text-xs text-muted">
              Total
            </div>
            <div class="text-xl font-semibold tabular-nums">
              {{ bill.currency !== 'USD' && bill.foreignTotal ? fmtForeign(bill.foreignTotal) : formatCents(bill.totalCents) }}
            </div>
            <div v-if="bill.currency !== 'USD'" class="text-xs text-muted tabular-nums" :title="bill.rate ? `1 ${bill.currency} = $${Number(bill.rate)}` : undefined">
              {{ estimate ? `About ${formatCents(bill.totalCents)} until paid` : `${formatCents(bill.totalCents)} in dollars` }}
            </div>
          </div>
          <div class="rounded-lg border border-default px-4 py-3">
            <div class="text-xs text-muted">
              Paid
            </div>
            <div class="text-xl font-semibold tabular-nums">
              {{ formatCents(bill.paidCents) }}
            </div>
          </div>
          <div class="rounded-lg border border-default px-4 py-3">
            <div class="text-xs text-muted flex items-center gap-2">
              Still owed <UBadge v-if="state" :color="state.color" variant="subtle" size="sm" :label="state.label" />
            </div>
            <div class="text-xl font-semibold tabular-nums">
              {{ estimate ? '≈ ' : '' }}{{ formatCents(bill.status === 'void' ? 0 : balance) }}
            </div>
          </div>
        </div>

        <div v-if="bill.markedPaidOn && bill.status === 'open'" class="flex items-start gap-2 rounded-md border border-default px-3 py-2 text-sm">
          <UIcon name="i-lucide-hourglass" class="size-4 mt-0.5 text-muted shrink-0" />
          <span>Paid on {{ date(bill.markedPaidOn) }} from {{ markedFrom }}, waiting for the bank. It goes into the books when its line is matched on the Bank tab.<template v-if="state?.color === 'error'"> It has waited a while: check it was charged to {{ markedFrom }}, or record the payment another way.</template></span>
        </div>

        <ExpenseFiles v-model="bill.files" v-model:error="error" :owner="{ billId: bill.id }" :apply="() => []" no-scan />

        <ul class="divide-y divide-default rounded-md border border-default text-sm">
          <li v-for="l in bill.lines" :key="l.id" class="flex items-start gap-3 px-3 py-2">
            <div class="flex-1 min-w-0">
              <div>{{ l.description || (l.matter ? 'Cost' : l.account) }}</div>
              <div class="text-xs text-muted truncate">
                {{ [l.matter ? `${l.billable ? 'Client cost on' : 'Firm cost on'} ${l.matter}${l.invoiced ? ' (invoiced to the client)' : ''}` : null, l.category, `${l.code} ${l.account}`].filter(Boolean).join(' · ') }}
              </div>
            </div>
            <span class="tabular-nums text-right">
              <template v-if="bill.currency !== 'USD' && l.foreignAmount != null">{{ fmtForeign(l.foreignAmount) }}<span class="block text-xs text-muted">{{ estimate ? 'about ' : '' }}{{ formatCents(l.amountCents) }}</span></template>
              <template v-else>{{ formatCents(l.amountCents) }}</template>
            </span>
          </li>
        </ul>
        <p v-if="bill.memo" class="text-sm whitespace-pre-line">
          <span class="text-muted">Note: </span>{{ bill.memo }}
        </p>

        <div v-if="bill.payments.length" class="space-y-1.5">
          <div class="text-sm font-medium">
            Payments
          </div>
          <ul class="divide-y divide-default rounded-md border border-default text-sm">
            <li v-for="p in bill.payments" :key="p.id" class="flex items-center gap-3 px-3 py-2">
              <span class="text-muted whitespace-nowrap">{{ date(p.paidOn) }}</span>
              <span class="flex-1 truncate">From {{ p.from }}<span v-if="p.method" class="text-muted"> · {{ methodLabel(p.method) }}</span><span v-if="p.reference" class="text-muted"> · {{ p.reference }}</span><span v-if="p.feeCents" class="text-muted"> · fee {{ formatCents(p.feeCents) }}</span>
                <span v-if="p.together?.length" class="block text-xs text-muted truncate" :title="p.together.map(t => `${t.vendor}${t.number ? ` No. ${t.number}` : ''}`).join(', ')">
                  Part of one payment of {{ formatCents(p.groupCents ?? 0) }} with {{ p.together.length === 1 ? `${p.together[0]!.vendor}${p.together[0]!.number ? ` No. ${p.together[0]!.number}` : ''}` : `${p.together.length} other expenses` }}
                </span></span>
              <UBadge v-if="p.matched" color="success" variant="subtle" size="sm" label="Seen at the bank" />
              <span class="tabular-nums">{{ formatCents(p.amountCents) }}</span>
              <UButton
                color="neutral" variant="ghost" size="xs" icon="i-lucide-trash-2" :disabled="p.matched || busy"
                :title="p.matched ? 'Tied to a bank transaction. Undo it on the Bank tab.' : 'Remove payment'" aria-label="Remove payment" @click="removePayment(p.id)"
              />
            </li>
          </ul>
        </div>

        <form v-if="pay.show" class="rounded-lg border border-primary/40 bg-primary/5 p-3 space-y-3" @submit.prevent="recordPayment">
          <div class="text-sm font-medium">
            Record a payment
          </div>
          <div class="grid sm:grid-cols-3 gap-3">
            <UFormField label="Paid on">
              <UInput v-model="pay.paidOn" type="date" class="w-full" />
            </UFormField>
            <UFormField :label="estimate ? 'Dollars it cost' : 'Amount'" :help="estimate ? `Estimated ${formatCents(bill.totalCents)}` : undefined">
              <UInput v-model="pay.amount" inputmode="decimal" :placeholder="estimate ? (bill.totalCents / 100).toFixed(2) : undefined" class="w-full" :ui="{ base: 'text-right' }" />
            </UFormField>
            <UFormField label="Paid from">
              <USelect v-model="pay.bankAccountId" :items="paidFromItems" class="w-full" />
            </UFormField>
            <UFormField label="Check or reference" hint="Optional">
              <UInput v-model="pay.reference" class="w-full" />
            </UFormField>
            <UFormField v-if="pay.bankAccountId !== PERSONAL" label="Sent by">
              <USelect v-model="pay.method" :items="methodItems" class="w-full" />
            </UFormField>
            <UFormField v-if="pay.bankAccountId !== PERSONAL" label="Bank fee" hint="On top">
              <UInput v-model="pay.fee" inputmode="decimal" class="w-full" :ui="{ base: 'text-right' }" @input="pay.feeTouched = true" />
            </UFormField>
          </div>
          <UCheckbox
            v-if="estimate" v-model="pay.settle"
            :label="`This pays the whole ${fmtForeign(bill.foreignTotal)}: change the expense to these dollars${cents(pay.amount) ? ` (${formatCents(cents(pay.amount))})` : ''}`"
            :description="pay.settle ? 'The client cost follows, and the rate it came to is kept.' : 'Left unticked, it is a part payment against the estimate.'"
          />
          <p v-if="pay.bankAccountId !== PERSONAL && cents(pay.fee) > 0" class="text-xs text-muted">
            The fee is entered on its own bank line, so the bank's separate fee charge matches it.
            <template v-if="onMatter && fees?.passThrough">
              The share for a client's matter goes on that matter as its own billable cost.
            </template>
            <template v-else>
              It is booked to Bank and merchant fees.
            </template>
          </p>
          <p class="text-xs text-muted">
            <template v-if="pay.bankAccountId === PERSONAL">
              You paid it yourself: it goes into the books now as owed back to you. Repaying you later is entered from the Bank tab, to Owed to shareholder.
            </template>
            <template v-else>
              Use this for a payment you made at the bank (ACH, wire, Zelle) or a check you wrote. When the bank's line arrives, match it to this payment. If the line is already on the Bank tab, record the payment from there instead.
            </template>
          </p>
          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" label="Cancel" @click="pay.show = false" />
            <UButton type="submit" label="Record payment" :loading="busy" />
          </div>
        </form>

        <p v-if="bill.billExternalId && bill.status === 'open' && !bill.orders.some(o => ['scheduled', 'processing'].includes(o.status))" class="flex items-start gap-2 rounded-md border border-default px-3 py-2 text-sm">
          <UIcon name="i-lucide-file-check" class="size-4 mt-0.5 text-muted shrink-0" />
          <span>This expense is at BILL with no payment scheduled. When you schedule one there, it shows here within a few minutes, or press Check now. It is recorded as paid when BILL takes the money from the bank.</span>
        </p>

        <div v-if="bill.orders.length || bill.billExternalId" class="space-y-1.5">
          <div class="flex items-center gap-2 text-sm font-medium">
            <span class="flex-1">Through {{ through }}</span>
            <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-refresh-cw" label="Check now" :loading="checking" @click="checkBill" />
          </div>
          <ul v-if="bill.orders.length" class="divide-y divide-default rounded-md border border-default text-sm">
            <li v-for="o in bill.orders" :key="o.id" class="px-3 py-2 space-y-1">
              <div class="flex items-center gap-3">
                <span class="text-muted whitespace-nowrap">{{ date(o.processOn) }}</span>
                <span class="flex-1 truncate">{{ methodLabel(o.method) }}<span v-if="o.targetCurrency && o.targetCurrency !== 'USD' && o.targetAmount" class="text-muted"> · {{ money(Number(o.targetAmount), o.targetCurrency) }} at {{ Number(o.rate).toFixed(4) }}</span><span v-if="o.feeCents" class="text-muted"> · fee {{ formatCents(o.feeCents) }}</span></span>
                <UBadge :color="orderColor(o)" variant="subtle" size="sm" :label="orderWords(o)" />
                <span class="tabular-nums">{{ formatCents(o.amountCents) }}</span>
                <UButton v-if="o.status === 'scheduled'" color="neutral" variant="ghost" size="xs" icon="i-lucide-x" :title="o.provider === 'wise' ? 'Cancel at Wise' : 'Cancel at BILL'" :aria-label="o.provider === 'wise' ? 'Cancel at Wise' : 'Cancel at BILL'" :disabled="busy" @click="cancelOrder(o)" />
              </div>
              <p v-if="o.problem" class="text-xs text-error">
                {{ o.problem }}
              </p>
            </li>
          </ul>
        </div>

        <div v-if="bp.show" class="rounded-lg border border-primary/40 bg-primary/5 p-3 space-y-3">
          <div class="text-sm font-medium">
            Pay with BILL<span v-if="bp.info?.environment === 'sandbox'" class="text-warning"> (sandbox)</span>
          </div>
          <div v-if="bp.loading" class="text-sm text-muted">
            Asking BILL
          </div>
          <template v-else-if="bp.info && !bp.info.ready">
            <p class="text-sm">
              Finish setting up BILL under Settings, Integrations: choose the bank account it pays from.
            </p>
          </template>
          <template v-else-if="bp.info && !bp.info.vendor">
            <p class="text-sm">
              {{ bill.vendor }} is not linked to a vendor at BILL yet. Pick them if they are already there, or add them. Their bank details are entered at BILL, never here; without them BILL mails a check.
            </p>
            <form class="flex gap-2" @submit.prevent="searchVendors">
              <UInput v-model="bp.search" placeholder="Vendor name at BILL" class="flex-1" />
              <UButton type="submit" color="neutral" variant="outline" label="Search" />
            </form>
            <ul v-if="bp.found.length" class="divide-y divide-default rounded-md border border-default text-sm bg-default">
              <li v-for="v in bp.found" :key="v.id" class="flex items-center gap-3 px-3 py-2">
                <span class="flex-1 truncate">{{ v.name }}<span class="text-muted"> · {{ [v.country, v.currency, v.email].filter(Boolean).join(' · ') }}</span></span>
                <UButton size="xs" label="Use this vendor" :loading="busy" @click="linkVendor({ billVendorId: v.id })" />
              </li>
            </ul>
            <UButton v-if="!bp.creating" color="neutral" variant="ghost" size="xs" icon="i-lucide-plus" label="Add them to BILL" @click="bp.creating = true" />
            <form v-else class="grid sm:grid-cols-6 gap-2" @submit.prevent="createVendor">
              <UInput v-model="bp.vendor.name" placeholder="Name" class="sm:col-span-3" aria-label="Name" :color="bp.badField === 'name' ? 'error' : undefined" :highlight="bp.badField === 'name'" />
              <UInput v-model="bp.vendor.email" placeholder="Email (optional)" class="sm:col-span-3" aria-label="Email" :color="bp.badField === 'email' ? 'error' : undefined" :highlight="bp.badField === 'email'" />
              <USelectMenu v-model="bp.vendor.country" :items="COUNTRY_ITEMS" value-key="value" placeholder="Country" class="sm:col-span-6 w-full" aria-label="Country" :color="bp.badField === 'country' ? 'error' : undefined" :highlight="bp.badField === 'country'" />
              <UInput v-model="bp.vendor.line1" placeholder="Street address" class="sm:col-span-4" aria-label="Street address" :color="bp.badField === 'line1' ? 'error' : undefined" :highlight="bp.badField === 'line1'" />
              <UInput v-model="bp.vendor.line2" placeholder="Suite or floor (optional)" class="sm:col-span-2" aria-label="Suite" />
              <UInput v-model="bp.vendor.city" placeholder="City" class="sm:col-span-2" aria-label="City" :color="bp.badField === 'city' ? 'error' : undefined" :highlight="bp.badField === 'city'" />
              <UInput v-model="bp.vendor.state" :placeholder="regionLabel" class="sm:col-span-2" :aria-label="regionLabel" :color="bp.badField === 'state' ? 'error' : undefined" :highlight="bp.badField === 'state'" />
              <UInput v-model="bp.vendor.zip" :placeholder="zipLabel" class="sm:col-span-2" :aria-label="zipLabel" :color="bp.badField === 'zip' ? 'error' : undefined" :highlight="bp.badField === 'zip'" />
              <div class="sm:col-span-6 flex justify-end gap-2">
                <UButton color="neutral" variant="ghost" label="Cancel" @click="bp.creating = false" />
                <UButton type="submit" label="Add to BILL" :loading="busy" />
              </div>
            </form>
          </template>
          <form v-else-if="bp.info?.vendor" class="space-y-3" @submit.prevent="sendToBill">
            <p class="text-sm">
              To <strong>{{ bp.info.vendor.name }}</strong> at BILL<span class="text-muted">{{ bp.info.vendor.bankAccountStatus && bp.info.vendor.bankAccountStatus !== 'NO_ACCOUNT' ? ', by bank transfer' : ', by mailed check (no bank details at BILL)' }}</span>.
              <template v-if="bp.info.vendor.currency !== 'USD'">
                <span class="text-error">They are paid in {{ bp.info.vendor.currency }}, which is not built here yet. Use "Only add it to BILL" and pay it there.</span>
              </template>
            </p>
            <div class="grid sm:grid-cols-3 gap-3">
              <UFormField label="Amount">
                <UInput v-model="bp.amount" inputmode="decimal" class="w-full" :ui="{ base: 'text-right' }" />
              </UFormField>
              <UFormField label="BILL takes it from the bank on">
                <UInput v-model="bp.processOn" type="date" :min="now" class="w-full" />
              </UFormField>
              <UFormField label="Arrives" help="BILL's estimate">
                <div class="text-sm py-1.5">
                  {{ bp.info.options?.deliveryDate ? date(bp.info.options.deliveryDate.slice(0, 10)) : '—' }}
                </div>
              </UFormField>
            </div>
            <p v-if="bp.info.options && !bp.info.options.available" class="text-sm text-error">
              {{ bp.info.options.reason || 'BILL says this payment cannot be made from the chosen bank account.' }}
            </p>
            <p v-if="!bp.info.trustedUntil && bp.info.environment === 'production'" class="text-sm text-warning">
              BILL needs a code from your phone first. Use "Trust this computer" under Settings, Integrations.
            </p>
            <p class="text-xs text-muted">
              "Send to BILL" schedules the payment for that date. "Only add it to BILL" puts it there unpaid, for you to review and pay in BILL. Nothing is entered in the books until BILL takes the money. Then the payment and BILL's fee are recorded here, and BILL's withdrawal matches it on the Bank tab.
            </p>
            <div class="flex justify-end gap-2">
              <UButton color="neutral" variant="ghost" label="Cancel" @click="bp.show = false" />
              <UButton v-if="!bill.billExternalId" color="neutral" variant="outline" icon="i-lucide-file-up" label="Only add it to BILL" title="Puts it in BILL unpaid, so you can review and pay it there" :loading="busy" @click="addToBillOnly" />
              <UButton type="submit" icon="i-lucide-send" label="Send to BILL" :loading="busy" :disabled="bp.info.vendor.currency !== 'USD' || cents(bp.amount) <= 0" />
            </div>
          </form>
        </div>

        <div v-if="wp.show" class="rounded-lg border border-primary/40 bg-primary/5 p-3 space-y-3">
          <div class="flex items-center gap-2 text-sm font-medium">
            <span class="flex-1">Pay with Wise<span v-if="wp.info?.environment === 'sandbox'" class="text-warning"> (sandbox)</span></span>
            <span v-if="wp.info?.balanceCents != null" class="text-xs text-muted font-normal">USD balance {{ formatCents(wp.info.balanceCents) }}</span>
          </div>
          <div v-if="wp.loading" class="text-sm text-muted">
            Asking Wise
          </div>
          <p v-else-if="wp.info && !wp.info.ready" class="text-sm">
            Finish setting up Wise under Settings, Integrations.
          </p>
          <template v-else-if="wp.info && !wp.info.recipient">
            <p class="text-sm">
              {{ bill.vendor }} is not linked to a recipient at Wise yet. Pick their bank account from the recipients saved in Wise; the one you pick is used for their payments from now on. To add a new one, add the recipient in Wise first (their bank details stay there, never here), then search again.
            </p>
            <form class="flex gap-2" @submit.prevent="searchRecipients">
              <UInput v-model="wp.search" placeholder="Recipient name at Wise" class="flex-1" />
              <UButton type="submit" color="neutral" variant="outline" label="Search" />
            </form>
            <ul v-if="wp.found.length" class="divide-y divide-default rounded-md border border-default text-sm bg-default max-h-60 overflow-y-auto">
              <li v-for="r in wp.found" :key="r.id" class="flex items-center gap-3 px-3 py-2">
                <span class="flex-1 truncate">{{ r.name }}<span class="text-muted"> · {{ [r.currency, r.country, r.summary].filter(Boolean).join(' · ') }}</span></span>
                <UButton size="xs" label="Use this recipient" :loading="busy" @click="linkRecipient(r.id)" />
              </li>
            </ul>
          </template>
          <form v-else-if="wp.info?.recipient" class="space-y-3" @submit.prevent="wp.quote ? sendWise() : getQuote()">
            <p class="text-sm">
              To <strong>{{ wp.info.recipient.name }}</strong> at Wise<span class="text-muted"> · {{ [wp.info.recipient.currency, wp.info.recipient.summary].filter(Boolean).join(' · ') }}</span>
              <UButton color="neutral" variant="link" size="xs" label="Change recipient" class="ml-1 px-0" @click="otherRecipient" />
            </p>
            <p v-if="bill.currency !== 'USD' && wp.info.recipient.currency !== bill.currency" class="text-sm text-error">
              This expense is in {{ bill.currency }}, but this recipient is paid in {{ wp.info.recipient.currency }}. Choose their {{ bill.currency }} bank account instead (add it as a recipient in Wise first if it is not there).
              <UButton color="neutral" variant="link" size="xs" label="Choose another recipient" class="px-0" @click="otherRecipient" />
            </p>
            <p v-else-if="estimate && wiseForeign" class="text-xs text-muted">
              Paying the whole {{ fmtForeign(bill.foreignTotal) }} changes the expense to what Wise charges for it in dollars, and keeps the rate.
            </p>
            <div class="grid sm:grid-cols-3 gap-3 items-end">
              <UFormField :label="wiseForeign ? `Amount in ${wp.info.recipient.currency}, from their invoice` : 'Amount'" class="sm:col-span-2">
                <UInput v-model="wp.amount" inputmode="decimal" class="w-full" :ui="{ base: 'text-right' }" />
              </UFormField>
              <UButton color="neutral" variant="outline" icon="i-lucide-calculator" label="Get Wise's price" :loading="wp.quoting" @click="getQuote" />
            </div>
            <div v-if="wp.quote" class="rounded-md border border-default bg-default p-3 text-sm space-y-1">
              <div v-if="wiseForeign" class="flex justify-between gap-3">
                <span class="text-muted">{{ bill.vendor }} gets</span>
                <span class="tabular-nums">{{ money(wp.quote.targetAmount, wp.quote.targetCurrency) }} <span class="text-muted">at {{ wp.quote.rate.toFixed(4) }}</span></span>
              </div>
              <div class="flex justify-between gap-3">
                <span class="text-muted">Payment</span>
                <span class="tabular-nums">{{ formatCents(wp.quote.amountCents) }}</span>
              </div>
              <div class="flex justify-between gap-3">
                <span class="text-muted">Wise's fee{{ onMatter && fees?.passThrough ? ', passed on to the client as its own line' : '' }}</span>
                <span class="tabular-nums">{{ formatCents(wp.quote.feeCents) }}</span>
              </div>
              <div class="flex justify-between gap-3 font-medium">
                <span>Taken from the Wise balance</span>
                <span class="tabular-nums">{{ formatCents(wp.quote.totalCents) }}</span>
              </div>
              <p v-if="wp.info.balanceCents != null && wp.quote.totalCents > wp.info.balanceCents" class="text-error">
                The Wise USD balance has {{ formatCents(wp.info.balanceCents) }}. Top it up from Chase first.
              </p>
            </div>
            <template v-if="wp.quote && wiseGap !== 0">
              <UCheckbox v-if="wiseForeign && canChange" v-model="wp.matchBill" :label="`Change this expense from ${formatCents(unsent)} to ${formatCents(wp.quote.amountCents)}, what the ${wp.quote.targetCurrency} cost in dollars`" />
              <p v-if="wiseGap > 0 && !(wiseForeign && canChange && wp.matchBill)" class="text-sm text-error">
                That is {{ formatCents(wiseGap) }} more than is left on this expense. Change the expense first.
              </p>
              <p v-else-if="wiseGap < 0 && !(wiseForeign && canChange && wp.matchBill)" class="text-sm text-muted">
                {{ formatCents(-wiseGap) }} will still be owed on this expense afterwards.
              </p>
            </template>
            <p class="text-xs text-muted">
              Wise pays it now from the USD balance. It is entered in the books at once, from the Wise balance, with Wise's fee on its own line. The price holds for a short while; get it again if it has been a few minutes.
            </p>
            <div class="flex justify-end gap-2">
              <UButton color="neutral" variant="ghost" label="Cancel" @click="wp.show = false" />
              <UButton type="submit" icon="i-lucide-globe" :label="wp.quote ? `Pay ${formatCents(wp.quote.totalCents)} with Wise` : 'Get price'" :loading="busy || wp.quoting" :disabled="!!wp.quote && wiseGap > 0 && !(wiseForeign && canChange && wp.matchBill)" />
            </div>
          </form>
        </div>

        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <div v-if="confirmVoid" class="flex items-center gap-2 text-sm">
          <span class="flex-1">Delete this expense? It is kept in the audit log, and {{ bill.lines.some(l => l.fromClio) ? 'the cost copied from Clio stays on its matter' : 'any cost it put on a matter is taken back off' }}.<template v-if="bill.billExternalId || bill.orders.some(o => o.status === 'scheduled')"> At BILL, its scheduled payment is cancelled and it is removed.</template></span>
          <UButton color="neutral" variant="ghost" label="Keep it" @click="confirmVoid = false" />
          <UButton color="error" label="Delete expense" :loading="busy" @click="voidBill" />
        </div>
        <div v-else class="flex items-center gap-2">
          <UButton v-if="canChange" color="neutral" variant="ghost" icon="i-lucide-trash-2" label="Delete" @click="confirmVoid = true" />
          <UButton v-if="canChange" color="neutral" variant="ghost" icon="i-lucide-pencil" label="Change" @click="editing = true" />
          <span v-else-if="bill.status !== 'void'" class="text-xs text-muted">Remove its payments to change or delete it.</span>
          <span class="flex-1" />
          <UButton color="neutral" variant="ghost" label="Close" @click="open = false" />
          <UButton v-if="bill.status === 'open' && !bill.markedPaidOn && wiseConnected && unsent > 0 && !bp.show && !pay.show && !wp.show" color="neutral" variant="outline" icon="i-lucide-globe" label="Pay with Wise" @click="startWisePay" />
          <UButton v-if="bill.status === 'open' && !bill.markedPaidOn && billConnected && bill.currency === 'USD' && unsent > 0 && !bp.show && !pay.show && !wp.show" color="neutral" variant="outline" icon="i-lucide-send" label="Pay with BILL" @click="startBillPay" />
          <UButton v-if="bill.status === 'open' && !pay.show && !bp.show && !wp.show" icon="i-lucide-banknote" label="Record payment" @click="startPay" />
        </div>
      </div>
    </template>
  </UModal>
</template>
