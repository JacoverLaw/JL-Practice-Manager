<script setup lang="ts">
import { formatCents, parseDollars } from '#shared/practice'
import { billState } from '#shared/bills'
import { BILL_STATUS_WORDS, PAY_METHOD_LABELS, PAY_METHODS, feeFor, type PaymentFees, type PayMethod } from '#shared/vendorPayments'

/** One vendor bill: enter or change it, see what has been paid, and record a payment. */
interface Pick { id: string, label: string }
const props = defineProps<{
  /** The bill to open, or null for a new one. */
  billId: string | null
  accounts: Pick[]
  vendors: Pick[]
  matters: Pick[]
  sources: { id: string, name: string, kind: string }[]
  /** Today at the firm, from the server, so dates agree with the books wherever the browser is. */
  today: string
  /** 1300 Client costs advanced: what a line for a client's matter is booked to unless changed. */
  advanceAccountId?: string
  /** The vendor a new bill starts with. */
  vendorId?: string
  /** Open straight on the payment form. */
  paying?: boolean
}>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ done: [message: string] }>()

interface Loaded {
  id: string, vendorId: string, vendor: string, number: string | null, billedOn: string, dueOn: string | null, memo: string | null
  totalCents: number, paidCents: number, status: string, billExternalId: string | null
  lines: { id: string, accountId: string, account: string, code: string, description: string, amountCents: number, matterId: string | null, matter: string | null, invoiced: boolean }[]
  payments: { id: string, paidOn: string, amountCents: number, reference: string | null, method: string | null, feeCents: number, from: string, bankTransactionId: string | null, matched: boolean }[]
  orders: { id: string, externalId: string, amountCents: number, feeCents: number, method: string, processOn: string, status: string, providerStatus: string | null, problem: string | null, billPaymentId: string | null }[]
}
interface Line { accountId: string | undefined, description: string, amount: string, matterId: string | undefined }
const bill = ref<Loaded | null>(null)
const editing = ref(false)
const form = reactive({ vendorId: undefined as string | undefined, number: '', billedOn: '', dueOn: '', memo: '', lines: [] as Line[] })
const pay = reactive({ show: false, paidOn: '', amount: '', bankAccountId: undefined as string | undefined, reference: '', method: 'ach' as PayMethod, fee: '0.00', feeTouched: false })
const busy = ref(false)
const loading = ref(false)
const error = ref('')
const confirmVoid = ref(false)
const now = computed(() => props.today)

const cents = (v: string) => parseDollars(v) ?? 0
const blank = (): Line => ({ accountId: undefined, description: '', amount: '', matterId: undefined })
function startPay() {
  if (!bill.value) return
  Object.assign(pay, { show: true, paidOn: now.value, amount: ((bill.value.totalCents - bill.value.paidCents) / 100).toFixed(2), bankAccountId: props.sources[0]?.id, reference: '', method: 'ach', feeTouched: false })
  suggestFee()
}

// ── Fees ─────────────────────────────────────────────────────────────────
const fees = ref<PaymentFees | null>(null)
/** The bank's usual charge for the method chosen; a card payment has none. Changing the fee by hand stops this. */
function suggestFee() {
  if (pay.feeTouched) return
  const from = props.sources.find(s => s.id === pay.bankAccountId)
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
  vendor: { name: '', email: '', line1: '', line2: '', city: '', state: '', zip: '', country: 'US' } })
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
  Object.assign(bp.vendor, { name: bill.value.vendor, email: c?.email?.split(/[,;\s]+/)[0] ?? '', line1: '', line2: '', city: '', state: '', zip: '', country: 'US' })
  // A US-style address on the contact fills in the form: "Street, City, ST 60601".
  const m = c?.address?.replace(/\n/g, ', ').match(/^(.+?),\s*([^,]+?),\s*([A-Z]{2})\s+(\d{5}(?:-\d{4})?)\s*$/)
  if (m) Object.assign(bp.vendor, { line1: m[1], city: m[2], state: m[3], zip: m[4] })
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
const createVendor = () => linkVendor({ create: { ...bp.vendor, email: bp.vendor.email || null, line2: bp.vendor.line2 || null, state: bp.vendor.state || null } })
async function sendToBill() {
  const method = bp.info?.vendor?.payBy?.toUpperCase().includes('CHECK') ? 'check' : bp.info?.vendor?.country && bp.info.vendor.country !== 'US' ? 'intl_wire' : 'ach'
  if (await run(() => $fetch(`/api/bills/${bill.value!.id}/bill-pay`, { method: 'POST', body: { amountCents: cents(bp.amount), processOn: bp.processOn, method } }), 'Payment sent to BILL')) bp.show = false
}
/** Puts the bill into BILL without paying it, to be reviewed and paid there. */
async function addToBillOnly() {
  if (await run(() => $fetch(`/api/bills/${bill.value!.id}/bill-send`, { method: 'POST' }), 'Bill added to BILL. Review and pay it there.')) bp.show = false
}
const cancelOrder = (id: string) => run(() => $fetch(`/api/vendor-payments/${id}/cancel`, { method: 'POST' }), 'Payment cancelled at BILL')
const checking = ref(false)
async function checkBill() {
  checking.value = true
  try {
    const r = await $fetch<{ recorded: string[], found?: string[], problems: string[] }>('/api/vendor-payments/sync', { method: 'POST' })
    emit('done', r.recorded.length ? 'BILL has sent the payment; it is recorded on the bill' : r.found?.length ? 'Found a payment scheduled at BILL' : r.problems[0] ?? 'Checked with BILL')
    await load()
  }
  catch (e) {
    fail(e)
  }
  finally {
    checking.value = false
  }
}
const orderWords = (o: { status: string, providerStatus: string | null }) =>
  o.status === 'canceled' ? 'Cancelled' : o.status === 'failed' ? 'Failed' : BILL_STATUS_WORDS[o.providerStatus ?? ''] ?? (o.providerStatus ? o.providerStatus.toLowerCase().replace(/_/g, ' ') : 'Scheduled')
const orderColor = (o: { status: string, problem: string | null }) => o.problem || o.status === 'failed' ? 'error' as const : o.status === 'paid' ? 'success' as const : o.status === 'canceled' ? 'neutral' as const : 'info' as const
function fill(b: Loaded) {
  Object.assign(form, {
    vendorId: b.vendorId, number: b.number ?? '', billedOn: b.billedOn, dueOn: b.dueOn ?? '', memo: b.memo ?? '',
    lines: b.lines.map(l => ({ accountId: l.accountId, description: l.description, amount: (l.amountCents / 100).toFixed(2), matterId: l.matterId ?? undefined }))
  })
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
watch(open, async (on) => {
  if (!on) return
  error.value = ''
  confirmVoid.value = false
  pay.show = false
  bp.show = false
  bill.value = null
  if (!fees.value) $fetch<PaymentFees>('/api/settings/payment-fees').then(f => fees.value = f).catch(() => {})
  if (props.billId) {
    editing.value = false
    await load()
    if (props.paying && bill.value && (bill.value as Loaded).status === 'open') startPay()
    // Whether "Pay with BILL" is offered; quietly off when BILL is not set up.
    $fetch<{ connected: boolean }>('/api/integrations/bill').then(r => billConnected.value = r.connected).catch(() => billConnected.value = false)
  }
  else {
    editing.value = true
    Object.assign(form, { vendorId: props.vendorId, number: '', billedOn: now.value, dueOn: '', memo: '', lines: [blank()] })
  }
})

// A cost the client will repay is an advance, so choosing a matter sets the account for the line.
function matterChosen(l: Line) {
  if (l.matterId && props.advanceAccountId) l.accountId = props.advanceAccountId
  else if (!l.matterId && l.accountId === props.advanceAccountId) l.accountId = undefined
}

const total = computed(() => form.lines.reduce((n, l) => n + cents(l.amount), 0))
const balance = computed(() => bill.value ? bill.value.totalCents - bill.value.paidCents : 0)
const state = computed(() => bill.value ? billState(bill.value, now.value) : null)
const canChange = computed(() => !!bill.value && bill.value.status === 'open' && bill.value.paidCents === 0)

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
async function save() {
  if (!form.vendorId) return void (error.value = 'Choose a vendor')
  if (form.lines.some(l => !l.accountId)) return void (error.value = 'Choose an account for every line')
  if (form.lines.some(l => cents(l.amount) <= 0)) return void (error.value = 'Enter an amount for every line')
  const body = {
    vendorId: form.vendorId, number: form.number || null, billedOn: form.billedOn, dueOn: form.dueOn || null, memo: form.memo || null,
    lines: form.lines.map(l => ({ accountId: l.accountId, description: l.description, amountCents: cents(l.amount), matterId: l.matterId ?? null }))
  }
  const id = bill.value?.id
  let problem = ''
  const saved = await run(async () => {
    const r = await (id ? $fetch<{ billProblem?: string }>(`/api/bills/${id}` as string, { method: 'PUT', body }) : $fetch('/api/bills', { method: 'POST', body }))
    problem = (r as { billProblem?: string })?.billProblem ?? ''
  }, id ? (bill.value?.billExternalId ? 'Bill saved, and updated at BILL' : 'Bill saved') : 'Bill entered', !id)
  if (saved) editing.value = false
  if (problem) error.value = problem
}
async function recordPayment() {
  if (!pay.bankAccountId) return void (error.value = 'Choose what it was paid from')
  if (await run(() => $fetch(`/api/bills/${bill.value!.id}/payments`, {
    method: 'POST', body: { paidOn: pay.paidOn, amountCents: cents(pay.amount), bankAccountId: pay.bankAccountId, reference: pay.reference || null, method: pay.method, feeCents: cents(pay.fee) }
  }), 'Payment recorded')) pay.show = false
}
const removePayment = (id: string) => run(() => $fetch(`/api/bill-payments/${id}`, { method: 'DELETE' }), 'Payment removed')
const voidBill = () => run(() => $fetch(`/api/bills/${bill.value!.id}/void`, { method: 'POST' }), 'Bill voided', true)

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string | null) => d ? day.format(new Date(`${d}T00:00:00Z`)) : ''
</script>

<template>
  <UModal
    v-model:open="open"
    :title="bill ? `Bill from ${bill.vendor}` : billId ? 'Bill' : 'New bill'"
    :description="bill ? [bill.number ? `No. ${bill.number}` : null, `Dated ${date(bill.billedOn)}`, bill.dueOn ? `due ${date(bill.dueOn)}` : null].filter(Boolean).join(' · ') : 'What a vendor has billed the firm. It reaches the books when it is paid.'"
    :ui="{ content: 'sm:max-w-3xl' }"
  >
    <template #body>
      <div v-if="loading && !bill" class="py-10 text-center text-muted text-sm">
        Loading
      </div>

      <form v-else-if="editing" class="space-y-4" @submit.prevent="save">
        <div class="grid sm:grid-cols-2 gap-3">
          <UFormField label="Vendor" required>
            <USelectMenu v-model="form.vendorId" :items="vendors" value-key="id" placeholder="Search your contacts" virtualize class="w-full" />
          </UFormField>
          <UFormField label="Their invoice number" hint="Optional">
            <UInput v-model="form.number" class="w-full" />
          </UFormField>
          <UFormField label="Bill date" required>
            <UInput v-model="form.billedOn" type="date" class="w-full" />
          </UFormField>
          <UFormField label="Due" hint="Optional">
            <UInput v-model="form.dueOn" type="date" class="w-full" />
          </UFormField>
        </div>

        <div class="space-y-2">
          <div class="text-sm font-medium">
            What it is for
          </div>
          <div v-for="(l, i) in form.lines" :key="i" class="rounded-md border border-default p-2 space-y-2">
            <div class="grid grid-cols-[1fr_8rem_2rem] gap-2 items-center">
              <USelectMenu v-model="l.accountId" :items="accounts" value-key="id" placeholder="Choose an account" class="w-full" :aria-label="`Account, line ${i + 1}`" />
              <UInput v-model="l.amount" inputmode="decimal" placeholder="0.00" :ui="{ base: 'text-right' }" :aria-label="`Amount, line ${i + 1}`" />
              <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="xs" :disabled="form.lines.length === 1" aria-label="Remove line" @click="form.lines.splice(i, 1)" />
            </div>
            <div class="grid sm:grid-cols-2 gap-2">
              <UInput v-model="l.description" placeholder="Description of this line (optional)" size="sm" class="w-full" :aria-label="`Description, line ${i + 1}`" />
              <USelectMenu v-model="l.matterId" :items="matters" value-key="id" placeholder="Cost for a client's matter? (optional)" icon="i-lucide-briefcase" size="sm" clear virtualize class="w-full" @update:model-value="matterChosen(l)" :aria-label="`Matter, line ${i + 1}`" />
            </div>
          </div>
          <div class="flex items-center gap-3 text-sm">
            <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-plus" label="Add a line" @click="form.lines.push(blank())" />
            <span class="flex-1" />
            <span class="text-muted">Total</span>
            <span class="font-semibold tabular-nums">{{ formatCents(total) }}</span>
          </div>
          <p v-if="form.lines.some(l => l.matterId)" class="text-xs text-muted">
            A line on a matter is added to that matter as a billable cost, so it goes on the client's next invoice. It is booked to Client costs advanced, and the client's payment pays that down.
          </p>
        </div>

        <UFormField label="Internal note" hint="Optional, never shown to a client">
          <UTextarea v-model="form.memo" :rows="2" autoresize class="w-full" />
        </UFormField>
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <div class="flex justify-end gap-2">
          <UButton color="neutral" variant="ghost" label="Cancel" @click="bill ? (editing = false, fill(bill)) : open = false" />
          <UButton type="submit" :label="bill ? 'Save changes' : 'Enter bill'" :loading="busy" :disabled="total <= 0" />
        </div>
      </form>

      <div v-else-if="bill" class="space-y-5">
        <div class="grid grid-cols-3 gap-3">
          <div class="rounded-lg border border-default px-4 py-3">
            <div class="text-xs text-muted">
              Total
            </div>
            <div class="text-xl font-semibold tabular-nums">
              {{ formatCents(bill.totalCents) }}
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
              {{ formatCents(bill.status === 'void' ? 0 : balance) }}
            </div>
          </div>
        </div>

        <ul class="divide-y divide-default rounded-md border border-default text-sm">
          <li v-for="l in bill.lines" :key="l.id" class="flex items-start gap-3 px-3 py-2">
            <div class="flex-1 min-w-0">
              <div>{{ l.code }} {{ l.account }}</div>
              <div v-if="l.description || l.matter" class="text-xs text-muted truncate">
                {{ [l.description, l.matter ? `Cost on ${l.matter}${l.invoiced ? ' (invoiced to the client)' : ''}` : null].filter(Boolean).join(' · ') }}
              </div>
            </div>
            <span class="tabular-nums">{{ formatCents(l.amountCents) }}</span>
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
              <span class="flex-1 truncate">From {{ p.from }}<span v-if="p.method" class="text-muted"> · {{ methodLabel(p.method) }}</span><span v-if="p.reference" class="text-muted"> · {{ p.reference }}</span><span v-if="p.feeCents" class="text-muted"> · fee {{ formatCents(p.feeCents) }}</span></span>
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
            <UFormField label="Amount">
              <UInput v-model="pay.amount" inputmode="decimal" class="w-full" :ui="{ base: 'text-right' }" />
            </UFormField>
            <UFormField label="Paid from">
              <USelect v-model="pay.bankAccountId" :items="sources.map(s => ({ label: s.name, value: s.id }))" class="w-full" />
            </UFormField>
            <UFormField label="Check or reference" hint="Optional">
              <UInput v-model="pay.reference" class="w-full" />
            </UFormField>
            <UFormField label="Sent by">
              <USelect v-model="pay.method" :items="methodItems" class="w-full" />
            </UFormField>
            <UFormField label="Bank fee" hint="On top">
              <UInput v-model="pay.fee" inputmode="decimal" class="w-full" :ui="{ base: 'text-right' }" @input="pay.feeTouched = true" />
            </UFormField>
          </div>
          <p v-if="cents(pay.fee) > 0" class="text-xs text-muted">
            The fee is entered on its own bank line, so the bank's separate fee charge matches it.
            <template v-if="onMatter && fees?.passThrough">
              The share for a client's matter goes on that matter as its own billable cost.
            </template>
            <template v-else>
              It is booked to Bank and merchant fees.
            </template>
          </p>
          <p class="text-xs text-muted">
            Use this for a payment you made at the bank (ACH, wire, Zelle), a check you wrote, or one not yet in the bank feed. When the bank's line arrives, match it to this payment. If the line is already on the Bank tab, record the payment from there instead.
          </p>
          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" label="Cancel" @click="pay.show = false" />
            <UButton type="submit" label="Record payment" :loading="busy" />
          </div>
        </form>

        <p v-if="bill.billExternalId && bill.status === 'open' && !bill.orders.some(o => ['scheduled', 'processing'].includes(o.status))" class="flex items-start gap-2 rounded-md border border-default px-3 py-2 text-sm">
          <UIcon name="i-lucide-file-check" class="size-4 mt-0.5 text-muted shrink-0" />
          <span>This bill is at BILL with no payment scheduled. When you schedule one there, it shows here within a few minutes, or press Check now. It is recorded as paid when BILL takes the money from the bank.</span>
        </p>

        <div v-if="bill.orders.length || bill.billExternalId" class="space-y-1.5">
          <div class="flex items-center gap-2 text-sm font-medium">
            <span class="flex-1">Through BILL</span>
            <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-refresh-cw" label="Check now" :loading="checking" @click="checkBill" />
          </div>
          <ul v-if="bill.orders.length" class="divide-y divide-default rounded-md border border-default text-sm">
            <li v-for="o in bill.orders" :key="o.id" class="px-3 py-2 space-y-1">
              <div class="flex items-center gap-3">
                <span class="text-muted whitespace-nowrap">{{ date(o.processOn) }}</span>
                <span class="flex-1 truncate">{{ methodLabel(o.method) }}<span v-if="o.feeCents" class="text-muted"> · fee {{ formatCents(o.feeCents) }}</span></span>
                <UBadge :color="orderColor(o)" variant="subtle" size="sm" :label="orderWords(o)" />
                <span class="tabular-nums">{{ formatCents(o.amountCents) }}</span>
                <UButton v-if="o.status === 'scheduled'" color="neutral" variant="ghost" size="xs" icon="i-lucide-x" title="Cancel at BILL" aria-label="Cancel at BILL" :disabled="busy" @click="cancelOrder(o.id)" />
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
              <UInput v-model="bp.vendor.name" placeholder="Name" class="sm:col-span-3" aria-label="Name" />
              <UInput v-model="bp.vendor.email" placeholder="Email (optional)" class="sm:col-span-3" aria-label="Email" />
              <UInput v-model="bp.vendor.line1" placeholder="Street address" class="sm:col-span-4" aria-label="Street address" />
              <UInput v-model="bp.vendor.line2" placeholder="Suite (optional)" class="sm:col-span-2" aria-label="Suite" />
              <UInput v-model="bp.vendor.city" placeholder="City" class="sm:col-span-2" aria-label="City" />
              <UInput v-model="bp.vendor.state" placeholder="State (IL)" class="sm:col-span-1" aria-label="State" />
              <UInput v-model="bp.vendor.zip" placeholder="ZIP" class="sm:col-span-2" aria-label="ZIP or postal code" />
              <UInput v-model="bp.vendor.country" placeholder="US" maxlength="2" class="sm:col-span-1" aria-label="Country code" />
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
                <span class="text-error">They are paid in {{ bp.info.vendor.currency }}, which is not built here yet. Use "Only add the bill to BILL" and pay it there.</span>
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
              "Send to BILL" schedules the payment for that date. "Only add the bill to BILL" puts it there unpaid, for you to review and pay in BILL. Nothing is entered in the books until BILL takes the money. Then the payment and BILL's fee are recorded on this bill, and BILL's withdrawal matches it on the Bank tab.
            </p>
            <div class="flex justify-end gap-2">
              <UButton color="neutral" variant="ghost" label="Cancel" @click="bp.show = false" />
              <UButton v-if="!bill.billExternalId" color="neutral" variant="outline" icon="i-lucide-file-up" label="Only add the bill to BILL" title="Puts the bill in BILL unpaid, so you can review and pay it there" :loading="busy" @click="addToBillOnly" />
              <UButton type="submit" icon="i-lucide-send" label="Send to BILL" :loading="busy" :disabled="bp.info.vendor.currency !== 'USD' || cents(bp.amount) <= 0" />
            </div>
          </form>
        </div>

        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <div v-if="confirmVoid" class="flex items-center gap-2 text-sm">
          <span class="flex-1">Void this bill? It stays on record, and any cost it put on a matter is taken back off.<template v-if="bill.billExternalId || bill.orders.some(o => o.status === 'scheduled')"> At BILL, its scheduled payment is cancelled and the bill is removed.</template></span>
          <UButton color="neutral" variant="ghost" label="Keep it" @click="confirmVoid = false" />
          <UButton color="error" label="Void bill" :loading="busy" @click="voidBill" />
        </div>
        <div v-else class="flex items-center gap-2">
          <UButton v-if="canChange" color="neutral" variant="ghost" icon="i-lucide-ban" label="Void" @click="confirmVoid = true" />
          <UButton v-if="canChange" color="neutral" variant="ghost" icon="i-lucide-pencil" label="Change" @click="editing = true" />
          <span v-else-if="bill.status !== 'void'" class="text-xs text-muted">Remove its payments to change or void this bill.</span>
          <span class="flex-1" />
          <UButton color="neutral" variant="ghost" label="Close" @click="open = false" />
          <UButton v-if="bill.status === 'open' && billConnected && unsent > 0 && !bp.show && !pay.show" color="neutral" variant="outline" icon="i-lucide-send" label="Pay with BILL" @click="startBillPay" />
          <UButton v-if="bill.status === 'open' && !pay.show && !bp.show" icon="i-lucide-banknote" label="Record payment" @click="startPay" />
        </div>
      </div>
    </template>
  </UModal>
</template>
