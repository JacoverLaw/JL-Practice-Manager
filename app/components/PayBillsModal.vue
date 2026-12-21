<script setup lang="ts">
import { formatCents, parseDollars } from '#shared/practice'
import { BILL_METHODS, PAY_METHOD_LABELS, PAY_METHODS, feeFor, type PaymentFees } from '#shared/vendorPayments'
import { formatForeign } from '#shared/currency'

/**
 * Pays several expenses with one payment: one check, wire or ACH recorded
 * here; marked paid to wait for its bank line; one payment through BILL; or
 * one Wise transfer. Each expense gets its own payment in the books, and the
 * payments are tied together so the single bank or Wise line finds them all.
 */
const props = defineProps<{ billIds: string[] }>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ done: [message: string] }>()

interface Item { id: string, vendorId: string, vendor: string, number: string | null, billedOn: string, dueOn: string | null, markedPaidOn: string | null, onMatter: boolean, owedCents: number, unsentCents: number, scheduled: boolean
  /** In another currency; `estimated` while nothing is paid, so its dollars are a guess until a payment settles them. */
  currency: string, foreignTotal: number | null, estimated: boolean }
interface WiseRecipient { id: string, name: string, currency: string, country: string | null, summary: string | null }
interface Info {
  today: string, sources: { id: string, name: string, kind: string }[], bills: Item[], oneVendor: { id: string, name: string } | null
  bill: { connected: boolean, ready?: boolean, trustedUntil?: string | null, environment?: string, unlinked?: string[] }
  wise: { connected: boolean, ready?: boolean, environment?: string, recipient?: WiseRecipient | null, balanceCents?: number | null }
}
interface WiseQuote { id: string, amountCents: number, feeCents: number, totalCents: number, targetCurrency: string, targetAmount: number, rate: number, expiresAt: string | null }

const info = ref<Info | null>(null)
const fees = ref<PaymentFees | null>(null)
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const how = ref<'record' | 'mark' | 'bill' | 'wise'>('record')
const amounts = reactive<Record<string, string>>({})
const PERSONAL = 'personal'
const pay = reactive({ paidOn: '', bankAccountId: undefined as string | undefined, reference: '', method: 'ach' as (typeof PAY_METHODS)[number], fee: '0.00', feeTouched: false, settle: true })
const bp = reactive({ processOn: '', method: 'ach' as (typeof BILL_METHODS)[number] })
const wp = reactive({ amount: '', quote: null as WiseQuote | null, quoting: false, matchBill: true })

const cents = (v: string) => parseDollars(v) ?? 0
const items = computed(() => info.value?.bills ?? [])
const total = computed(() => items.value.reduce((n, b) => n + cents(amounts[b.id] ?? ''), 0))
const owedTotal = computed(() => items.value.reduce((n, b) => n + b.owedCents, 0))
const vendors = computed(() => new Set(items.value.map(b => b.vendorId)).size)
const anyOnMatter = computed(() => items.value.some(b => b.onMatter))
const anyScheduled = computed(() => items.value.some(b => b.scheduled))
const anyMarked = computed(() => items.value.some(b => b.markedPaidOn))
const sources = computed(() => info.value?.sources ?? [])
const paidFromItems = computed(() => [...sources.value.map(s => ({ label: s.name, value: s.id })), { label: 'Me, personally (the firm owes it back)', value: PERSONAL }])
const markFromItems = computed(() => sources.value.map(s => ({ label: s.name, value: s.id })))
const methodItems = PAY_METHODS.map(m => ({ label: PAY_METHOD_LABELS[m], value: m }))
const billMethodItems = BILL_METHODS.map(m => ({ label: PAY_METHOD_LABELS[m], value: m }))
const wiseForeign = computed(() => !!info.value?.wise.recipient && info.value.wise.recipient.currency !== 'USD')
const anyEstimated = computed(() => items.value.some(b => b.estimated))
const currencies = computed(() => [...new Set(items.value.map(b => b.currency))])
/** The invoices' own total, when they are all in one foreign currency. */
const foreignTotal = computed(() => currencies.value.length === 1 && currencies.value[0] !== 'USD' ? items.value.reduce((n, b) => n + (b.foreignTotal ?? 0), 0) : null)

const howItems = computed(() => [
  { label: 'Record a payment', value: 'record' },
  { label: 'Mark paid, wait for the bank', value: 'mark' },
  ...(info.value?.bill.connected ? [{ label: 'Pay with BILL', value: 'bill' }] : []),
  ...(info.value?.wise.connected ? [{ label: 'Pay with Wise', value: 'wise' }] : [])
])

function suggestFee() {
  if (pay.feeTouched) return
  const from = sources.value.find(s => s.id === pay.bankAccountId)
  const rule = from?.kind === 'checking' ? fees.value?.bank[pay.method] : undefined
  pay.fee = (feeFor(rule, total.value) / 100).toFixed(2)
}
watch(() => [pay.method, pay.bankAccountId, total.value], suggestFee)
watch(() => wp.amount, () => wp.quote = null)

watch(open, async (on) => {
  if (!on) return
  error.value = ''
  info.value = null
  how.value = 'record'
  for (const k of Object.keys(amounts)) delete amounts[k]
  if (!fees.value) $fetch<PaymentFees>('/api/settings/payment-fees').then(f => fees.value = f).catch(() => {})
  loading.value = true
  try {
    info.value = await $fetch<Info>('/api/bills/pay-several', { query: { ids: props.billIds.join(',') } })
    for (const b of info.value.bills) amounts[b.id] = (b.unsentCents / 100).toFixed(2)
    Object.assign(pay, { paidOn: info.value.today, bankAccountId: info.value.sources[0]?.id, reference: '', method: 'ach', feeTouched: false, settle: true })
    Object.assign(bp, { processOn: info.value.today, method: 'ach' })
    const sameCurrency = foreignTotal.value != null && currencies.value[0] === info.value.wise.recipient?.currency && items.value.every(b => b.estimated)
    Object.assign(wp, { amount: wiseForeign.value ? (sameCurrency ? String(foreignTotal.value) : '') : (owedTotal.value / 100).toFixed(2), quote: null, matchBill: true })
    suggestFee()
  }
  catch (e) {
    fail(e)
  }
  finally {
    loading.value = false
  }
})

const fail = (e: any) => error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not do that'
async function run(work: () => Promise<unknown>, message: string) {
  busy.value = true
  error.value = ''
  try {
    await work()
    emit('done', message)
    open.value = false
  }
  catch (e) {
    fail(e)
  }
  finally {
    busy.value = false
  }
}
const parts = () => items.value.map(b => ({ billId: b.id, amountCents: cents(amounts[b.id] ?? ''), settle: b.estimated && pay.settle })).filter(p => p.amountCents > 0)
const n = (k: number) => k === 1 ? '1 expense' : `${k} expenses`

function record() {
  if (!pay.bankAccountId) return void (error.value = 'Choose what it was paid from')
  const personal = pay.bankAccountId === PERSONAL
  const bills = parts()
  run(() => $fetch('/api/bills/pay', {
    method: 'POST',
    body: { bills, paidOn: pay.paidOn, bankAccountId: personal ? null : pay.bankAccountId, reference: pay.reference || null, method: personal ? null : pay.method, feeCents: personal ? 0 : cents(pay.fee) }
  }), `One payment of ${formatCents(total.value)} recorded on ${n(bills.length)}`)
}
function mark() {
  if (!pay.bankAccountId || pay.bankAccountId === PERSONAL) return void (error.value = 'Choose the bank account or card it was paid from')
  run(() => $fetch('/api/bills/mark-paid', { method: 'POST', body: { billIds: items.value.map(b => b.id), on: pay.paidOn, from: pay.bankAccountId } }),
    `${n(items.value.length)} marked paid, waiting for the bank`)
}
function sendToBill() {
  run(() => $fetch('/api/bills/bill-pay-many', { method: 'POST', body: { bills: parts().map(({ settle: _, ...p }) => p), processOn: bp.processOn, method: bp.method } }), `Sent to BILL: ${formatCents(total.value)} for ${n(parts().length)}`)
}
const typed = (v: string) => Number(String(v).replace(/[^0-9.]/g, ''))
async function getQuote() {
  error.value = ''
  wp.quote = null
  const amount = typed(wp.amount)
  if (!(amount > 0)) return void (error.value = wiseForeign.value ? `Enter the total in ${info.value?.wise.recipient?.currency} from their invoices` : 'Enter the amount')
  wp.quoting = true
  try {
    wp.quote = await $fetch<WiseQuote>('/api/bills/wise-quote', { method: 'POST', body: { billIds: items.value.map(b => b.id), ...(wiseForeign.value ? { targetAmount: amount } : { amountCents: cents(wp.amount) }) } })
  }
  catch (e) {
    fail(e)
  }
  finally {
    wp.quoting = false
  }
}
const wiseGap = computed(() => wp.quote ? wp.quote.amountCents - owedTotal.value : 0)
const canMatch = computed(() => wiseForeign.value && !anyScheduled.value && items.value.every(b => b.owedCents === b.unsentCents))
function sendWise() {
  if (!wp.quote) return
  run(async () => {
    const r = await $fetch<{ problem: string | null }>('/api/bills/wise-pay', { method: 'POST', body: { billIds: items.value.map(b => b.id), quoteId: wp.quote!.id, matchBill: wp.matchBill } })
    if (r.problem) throw { data: { statusMessage: r.problem } }
  }, `Paid ${n(items.value.length)} with one Wise transfer`)
}
const money = (amount: number, currency: string) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount)

/** Why a way of paying cannot be used for this choice of expenses, or null. */
const blocked = computed(() => {
  const i = info.value
  if (!i) return null
  if (how.value === 'mark' && anyScheduled.value) return 'One of these has a payment on its way through BILL or Wise.'
  if (how.value === 'bill') {
    if (currencies.value.some(c => c !== 'USD')) return 'BILL is only used here for dollar payments. Pay expenses in another currency with Wise, or record the payment.'
    if (!i.bill.ready) return 'Finish setting up BILL under Settings, Integrations: choose the bank account it pays from.'
    if (i.bill.unlinked?.length) return `${i.bill.unlinked.join(', ')} ${i.bill.unlinked.length === 1 ? 'is' : 'are'} not linked to a vendor at BILL yet. Open one of their expenses and choose Pay with BILL to link them, then come back.`
  }
  if (how.value === 'wise') {
    if (vendors.value > 1) return 'One Wise transfer goes to one vendor. Choose expenses from the same vendor.'
    if (!i.wise.ready) return 'Finish setting up Wise under Settings, Integrations.'
    if (!i.wise.recipient) return `${i.oneVendor?.name ?? 'This vendor'} is not linked to a recipient at Wise yet. Open one of their expenses and choose Pay with Wise to link them, then come back.`
    if (anyScheduled.value) return 'One of these has a payment on its way already. Pay the rest one at a time.'
    if (currencies.value.length > 1) return 'These expenses are in different currencies. Pay each currency with its own transfer.'
    if (currencies.value[0] !== 'USD' && currencies.value[0] !== i.wise.recipient.currency) return `These expenses are in ${currencies.value[0]}, but ${i.oneVendor?.name ?? 'the vendor'}'s recipient at Wise is paid in ${i.wise.recipient.currency}. Open one of the expenses and choose another recipient under Pay with Wise.`
  }
  return null
})
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string | null) => d ? day.format(new Date(`${d}T00:00:00Z`)) : ''
</script>

<template>
  <UModal v-model:open="open" :title="`Pay ${n(billIds.length)} at once`" :description="info?.oneVendor ? `To ${info.oneVendor.name}` : info ? `To ${vendors} vendors` : undefined" :ui="{ content: 'sm:max-w-2xl' }">
    <template #body>
      <div v-if="loading && !info" class="py-10 text-center text-muted text-sm">
        Loading
      </div>
      <div v-else-if="info" class="space-y-4">
        <ul class="divide-y divide-default rounded-md border border-default text-sm max-h-64 overflow-y-auto">
          <li v-for="b in items" :key="b.id" class="flex items-center gap-3 px-3 py-2">
            <span class="flex-1 min-w-0 truncate">
              {{ b.vendor }}<span v-if="b.number" class="text-muted"> · No. {{ b.number }}</span><span v-if="b.dueOn" class="text-muted"> · due {{ date(b.dueOn) }}</span>
              <span v-if="b.scheduled" class="text-warning"> · {{ formatCents(b.owedCents - b.unsentCents) }} already on its way</span>
            </span>
            <span class="tabular-nums text-muted whitespace-nowrap">
              <template v-if="b.currency !== 'USD' && b.foreignTotal">{{ formatForeign(b.foreignTotal, b.currency) }}, {{ b.estimated ? 'about ' : '' }}</template>owed {{ formatCents(b.owedCents) }}
            </span>
            <UInput v-if="how === 'record' || how === 'bill'" v-model="amounts[b.id]" size="sm" inputmode="decimal" class="w-28" :ui="{ base: 'text-right' }" :aria-label="`Amount for ${b.vendor} ${b.number ?? ''}`" />
          </li>
        </ul>
        <div class="flex items-center justify-between text-sm">
          <span class="text-muted">{{ how === 'record' || how === 'bill' ? 'One payment of' : 'Owed in all' }}</span>
          <span class="font-semibold tabular-nums">{{ formatCents(how === 'record' || how === 'bill' ? total : owedTotal) }}</span>
        </div>

        <UTabs v-model="how" :items="howItems" :content="false" size="xs" />

        <UAlert v-if="blocked" color="warning" variant="subtle" :title="blocked" />

        <form v-else-if="how === 'record'" class="space-y-3" @submit.prevent="record">
          <div class="grid sm:grid-cols-3 gap-3">
            <UFormField label="Paid on">
              <UInput v-model="pay.paidOn" type="date" :max="info.today" class="w-full" />
            </UFormField>
            <UFormField label="Paid from" class="sm:col-span-2">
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
            v-if="anyEstimated" v-model="pay.settle"
            label="This pays the invoices in other currencies in full: change each to the dollars entered for it"
            description="Their amounts above are estimates. Enter what each actually cost."
          />
          <p class="text-xs text-muted">
            <template v-if="pay.bankAccountId === PERSONAL">
              You paid them yourself: they go into the books now as owed back to you.
            </template>
            <template v-else>
              Each expense gets its own payment in the books, tied together as one payment, so the single line on the bank statement matches all of them at once.
              <template v-if="cents(pay.fee) > 0">
                The fee is shared across them by amount<template v-if="anyOnMatter && fees?.passThrough">, and a client's share goes on their matter as a billable cost</template>.
              </template>
              If the bank line is already on the Bank tab, record it from there instead: open the line and choose "Pays an expense".
            </template>
          </p>
          <UAlert v-if="error" color="error" variant="subtle" :title="error" />
          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
            <UButton type="submit" icon="i-lucide-banknote" :label="`Record ${formatCents(total)}`" :loading="busy" :disabled="total <= 0" />
          </div>
        </form>

        <form v-else-if="how === 'mark'" class="space-y-3" @submit.prevent="mark">
          <div class="grid sm:grid-cols-3 gap-3">
            <UFormField label="Paid on">
              <UInput v-model="pay.paidOn" type="date" :max="info.today" class="w-full" />
            </UFormField>
            <UFormField label="Paid from" class="sm:col-span-2">
              <USelect v-model="pay.bankAccountId" :items="markFromItems" class="w-full" />
            </UFormField>
          </div>
          <p class="text-xs text-muted">
            Nothing goes into the books yet. The expenses wait under "Waiting for the bank", and when the payment's line arrives on the Bank tab it is offered with all {{ items.length }} ticked, for one click.
            <template v-if="anyMarked">
              Some of these are already marked paid; they take the new date and account.
            </template>
          </p>
          <UAlert v-if="error" color="error" variant="subtle" :title="error" />
          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
            <UButton type="submit" icon="i-lucide-clock" label="Mark paid" :loading="busy" />
          </div>
        </form>

        <form v-else-if="how === 'bill'" class="space-y-3" @submit.prevent="sendToBill">
          <div class="grid sm:grid-cols-3 gap-3">
            <UFormField label="BILL takes it from the bank on">
              <UInput v-model="bp.processOn" type="date" :min="info.today" class="w-full" />
            </UFormField>
            <UFormField label="Usually sent by" help="For the fee; BILL decides">
              <USelect v-model="bp.method" :items="billMethodItems" class="w-full" />
            </UFormField>
          </div>
          <p v-if="!info.bill.trustedUntil && info.bill.environment === 'production'" class="text-sm text-warning">
            BILL needs a code from your phone first. Use "Trust this computer" under Settings, Integrations.
          </p>
          <p class="text-xs text-muted">
            BILL pays a vendor's expenses in one payment when that vendor is set at BILL to combine payments; otherwise it sends one payment for each.<template v-if="vendors > 1"> Each vendor gets their own payment.</template>
            Nothing is entered in the books until BILL takes the money; then each expense is recorded, and BILL's withdrawal matches them on the Bank tab.
          </p>
          <UAlert v-if="error" color="error" variant="subtle" :title="error" />
          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
            <UButton type="submit" icon="i-lucide-send" :label="`Send ${formatCents(total)} to BILL`" :loading="busy" :disabled="total <= 0" />
          </div>
        </form>

        <form v-else-if="how === 'wise' && info.wise.recipient" class="space-y-3" @submit.prevent="wp.quote ? sendWise() : getQuote()">
          <p class="text-sm flex items-center gap-2">
            <span class="flex-1">To <strong>{{ info.wise.recipient.name }}</strong> at Wise<span class="text-muted"> · {{ [info.wise.recipient.currency, info.wise.recipient.summary].filter(Boolean).join(' · ') }}</span></span>
            <span v-if="info.wise.balanceCents != null" class="text-xs text-muted">USD balance {{ formatCents(info.wise.balanceCents) }}</span>
          </p>
          <div class="grid sm:grid-cols-3 gap-3 items-end">
            <UFormField :label="wiseForeign ? `Total in ${info.wise.recipient.currency}, from their invoices` : 'Amount'" class="sm:col-span-2">
              <UInput v-model="wp.amount" inputmode="decimal" class="w-full" :ui="{ base: 'text-right' }" />
            </UFormField>
            <UButton color="neutral" variant="outline" icon="i-lucide-calculator" label="Get Wise's price" :loading="wp.quoting" @click="getQuote" />
          </div>
          <div v-if="wp.quote" class="rounded-md border border-default bg-default p-3 text-sm space-y-1">
            <div v-if="wiseForeign" class="flex justify-between gap-3">
              <span class="text-muted">{{ info.oneVendor?.name }} gets</span>
              <span class="tabular-nums">{{ money(wp.quote.targetAmount, wp.quote.targetCurrency) }} <span class="text-muted">at {{ wp.quote.rate.toFixed(4) }}</span></span>
            </div>
            <div class="flex justify-between gap-3">
              <span class="text-muted">Payment</span>
              <span class="tabular-nums">{{ formatCents(wp.quote.amountCents) }}</span>
            </div>
            <div class="flex justify-between gap-3">
              <span class="text-muted">Wise's fee, shared across the expenses</span>
              <span class="tabular-nums">{{ formatCents(wp.quote.feeCents) }}</span>
            </div>
            <div class="flex justify-between gap-3 font-medium">
              <span>Taken from the Wise balance</span>
              <span class="tabular-nums">{{ formatCents(wp.quote.totalCents) }}</span>
            </div>
            <p v-if="info.wise.balanceCents != null && wp.quote.totalCents > info.wise.balanceCents" class="text-error">
              The Wise USD balance has {{ formatCents(info.wise.balanceCents) }}. Top it up from Chase first.
            </p>
          </div>
          <template v-if="wp.quote && wiseGap !== 0">
            <UCheckbox v-if="canMatch" v-model="wp.matchBill" :label="`Change the expenses from ${formatCents(owedTotal)} to ${formatCents(wp.quote.amountCents)}, what the ${wp.quote.targetCurrency} cost in dollars, each in proportion`" />
            <p v-if="!(canMatch && wp.matchBill)" class="text-sm text-error">
              One transfer has to pay these in full: {{ formatCents(owedTotal) }} is owed and Wise would pay {{ formatCents(wp.quote.amountCents) }}. Change the amount, or pay them one at a time.
            </p>
          </template>
          <p class="text-xs text-muted">
            Wise pays it now from the USD balance, as one transfer with the invoice numbers as its reference. Each expense is entered in the books at once, from the Wise balance, with its share of Wise's fee.
          </p>
          <UAlert v-if="error" color="error" variant="subtle" :title="error" />
          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
            <UButton type="submit" icon="i-lucide-globe" :label="wp.quote ? `Pay ${formatCents(wp.quote.totalCents)} with Wise` : 'Get price'" :loading="busy || wp.quoting" :disabled="!!wp.quote && wiseGap !== 0 && !(canMatch && wp.matchBill)" />
          </div>
        </form>
        <UAlert v-if="error && blocked" color="error" variant="subtle" :title="error" />
      </div>
      <UAlert v-else-if="error" color="error" variant="subtle" :title="error" />
    </template>
  </UModal>
</template>
