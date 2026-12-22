<script setup lang="ts">
import { formatCents, parseDollars } from '#shared/practice'
import { bankDisplayName, guessPaymentMethod, ruleTextFrom, type OpenInvoice } from '#shared/bank'
import { estimated, type OpenBill, type UnpaidCost } from '#shared/bills'
import { formatForeign } from '#shared/currency'
import type { BankRuleDraft } from '~/components/BankRuleModal.vue'

/**
 * Everything that can be done with one bank line, in a panel beside the list:
 * enter it, split it, match it to entries in the books, pay an invoice or a
 * bill with it, or set it aside. Finishing a line hands back to the list,
 * which moves on to the next one.
 */
export interface BankLine {
  id: string, postedOn: string, description: string, amountCents: number, checkNumber: string | null, bankType: string | null
  invoices: OpenInvoice[]
  bills: OpenBill[]
  /** Several unpaid expenses that together make up this withdrawal, when no single one does. */
  billSet?: OpenBill[] | null
  costs?: UnpaidCost[]
  /** Money sent to Wise that has already arrived there, less a fee. */
  topUp?: { arrivedCents: number, feeCents: number, feeAccountId: string } | null
  status: string, suggestedAccountId: string | null, payeeId: string | null, expenseId: string | null, note: string | null, postedTo: string[]
  candidates: { lineId: string, entryId: string, date: string, memo: string, source: string, amountCents: number, exact: boolean, together?: string[] | null
    /** On a top-up that reached Wise a little short: what Wise kept. */
    feeCents?: number }[]
}
const props = defineProps<{ line: BankLine | null, accounts: { id: string, label: string }[], payees: { id: string, label: string }[], matters: { id: string, label: string }[], openInvoices?: OpenInvoice[], canPayInvoices?: boolean, openBills?: OpenBill[], advanceAccountId?: string, start?: 'split' | 'match' | 'invoice' | 'bill', trust?: boolean
  /** Other lines waiting for review that look like this one, offered to be entered the same way. */
  similar?: BankLine[] }>()
const emit = defineEmits<{ done: [message: string, ids: string[]], skip: [], close: [], /** A contact, matter or account was added from a picker. */ added: []
  /** Open the rule editor, filled in from this line. */
  rule: [draft: Partial<BankRuleDraft>] }>()

/** The invoice, expense, cost or books entry being looked at in a window. */
const preview = ref<{ kind: 'invoice' | 'bill' | 'cost' | 'entry', id: string } | null>(null)
function makeRule() {
  if (!props.line) return
  emit('rule', {
    contains: rememberText.value.trim() || ruleTextFrom(props.line.description),
    textMatch: 'contains',
    direction: props.line.amountCents < 0 ? 'out' : 'in',
    accountId: parts.value.length === 1 ? parts.value[0]!.accountId ?? null : null,
    payeeId: payeeId.value ?? null
  })
}

interface Part { accountId: string | undefined, amount: string }
const mode = ref<'split' | 'match' | 'invoice' | 'bill'>('split')
const parts = ref<Part[]>([])
const note = ref('')
const payeeId = ref<string | undefined>()
const onMatter = ref(false)
const matterId = ref<string | undefined>()
const remember = ref(false)
const rememberText = ref('')
const picked = ref<string[]>([])
const busy = ref(false)
const error = ref('')
const total = computed(() => Math.abs(props.line?.amountCents ?? 0))
const withSimilar = ref(true)

// A charge for a client's matter is money advanced for the client, unless another account is chosen.
watch(onMatter, (on) => {
  const part = parts.value[0]
  if (!part || !props.advanceAccountId) return
  if (on) part.accountId = props.advanceAccountId
  else if (part.accountId === props.advanceAccountId) part.accountId = props.line?.suggestedAccountId ?? undefined
})

const cents = (v: string) => parseDollars(v) ?? 0

// Paying unpaid invoices with this deposit.
const invoiceSearch = ref('')
const invoiceAmounts = reactive<Record<string, string>>({})
const method = ref<'check' | 'ach' | 'card' | 'wire' | 'other'>('other')
const METHODS = [{ label: 'Check', value: 'check' }, { label: 'ACH or Zelle', value: 'ach' }, { label: 'Card', value: 'card' }, { label: 'Wire', value: 'wire' }, { label: 'Other', value: 'other' }]
const showInvoices = computed(() => !!props.canPayInvoices && (props.line?.amountCents ?? 0) > 0)
const invoiceTotal = computed(() => Object.values(invoiceAmounts).reduce((n, v) => n + cents(v), 0))
const invoiceLeft = computed(() => total.value - invoiceTotal.value)
const listed = computed(() => {
  const q = invoiceSearch.value.trim().toLowerCase()
  const suggested = new Set((props.line?.invoices ?? []).map(i => i.id))
  return (props.openInvoices ?? [])
    .filter(i => !q || `${i.number ?? ''} ${i.client} ${i.matter}`.toLowerCase().includes(q))
    .sort((a, b) => Number(suggested.has(b.id)) - Number(suggested.has(a.id)) || Number(b.id in invoiceAmounts) - Number(a.id in invoiceAmounts))
    .slice(0, 60)
})
function toggleInvoice(i: OpenInvoice) {
  if (i.id in invoiceAmounts) delete invoiceAmounts[i.id]
  else invoiceAmounts[i.id] = (Math.max(0, Math.min(i.balanceCents, invoiceLeft.value)) / 100).toFixed(2)
}
/** Every invoice that could be ticked, by id, for its balance. */
const invoicesById = computed(() => new Map([...(props.openInvoices ?? []), ...(props.line?.invoices ?? [])].map(i => [i.id, i])))
/** Ticked invoices this deposit pays only part of, with what would still be owed. */
const shortInvoices = computed(() => Object.entries(invoiceAmounts).flatMap(([id, v]) => {
  const inv = invoicesById.value.get(id)
  const paying = cents(v)
  return inv && paying > 0 && paying < inv.balanceCents ? [{ ...inv, payingCents: paying, shortCents: inv.balanceCents - paying }] : []
}))
const shortTotal = computed(() => shortInvoices.value.reduce((n, i) => n + i.shortCents, 0))
/** The question asked when the deposit is less than what the invoices owe. */
const askWriteOff = ref(false)
const writeOffReason = ref('')
function payInvoices() {
  const parts = Object.entries(invoiceAmounts).map(([invoiceId, v]) => ({ invoiceId, amountCents: cents(v) }))
  if (parts.some(p => p.amountCents <= 0)) return void (error.value = 'Enter an amount for each invoice ticked')
  if (shortInvoices.value.length) {
    writeOffReason.value = ''
    askWriteOff.value = true
    return
  }
  recordInvoicePayment(false)
}
/** Records the payment, writing off what is left owing on short-paid invoices when asked to. */
function recordInvoicePayment(writeOff: boolean) {
  askWriteOff.value = false
  const short = new Map(shortInvoices.value.map(i => [i.id, i.shortCents]))
  const parts = Object.entries(invoiceAmounts).map(([invoiceId, v]) => ({ invoiceId, amountCents: cents(v), writeOffCents: writeOff ? short.get(invoiceId) ?? null : null }))
  const message = parts.length === 1 ? 'Payment recorded on the invoice' : `Payments recorded on ${parts.length} invoices`
  run('invoice-payment', { invoices: parts, method: method.value, writeOffReason: writeOff ? writeOffReason.value.trim() || null : null },
    writeOff ? `${message}, ${formatCents(shortTotal.value)} written off` : message)
}

// Paying unpaid vendor bills with this withdrawal or card charge.
const billSearch = ref('')
const billAmounts = reactive<Record<string, string>>({})
const showBills = computed(() => !props.trust && (props.line?.amountCents ?? 0) < 0)
const billTotal = computed(() => Object.values(billAmounts).reduce((n, v) => n + cents(v), 0))
const billLeft = computed(() => total.value - billTotal.value)
const billsListed = computed(() => {
  const q = billSearch.value.trim().toLowerCase()
  const suggested = new Set([...(props.line?.bills ?? []), ...(props.line?.billSet ?? [])].map(b => b.id))
  return (props.openBills ?? [])
    .filter(b => !q || `${b.vendor} ${b.number ?? ''}`.toLowerCase().includes(q))
    .sort((a, b) => Number(suggested.has(b.id)) - Number(suggested.has(a.id)) || Number(b.id in billAmounts) - Number(a.id in billAmounts))
    .slice(0, 60)
})
function toggleBill(b: OpenBill) {
  if (b.id in billAmounts) delete billAmounts[b.id]
  // In another currency the dollars on the bank line are what it cost, so it takes what is left of the line.
  else billAmounts[b.id] = (Math.max(0, estimated(b) ? billLeft.value : Math.min(b.balanceCents, billLeft.value)) / 100).toFixed(2)
}
function payBills() {
  const open = new Map((props.openBills ?? []).map(b => [b.id, b]))
  // A bill in another currency is paid in full by what left the bank: it is changed to those dollars.
  const parts = Object.entries(billAmounts).map(([billId, v]) => ({ billId, amountCents: cents(v), settle: estimated(open.get(billId) ?? {}) }))
  if (parts.some(p => p.amountCents <= 0)) return void (error.value = 'Enter an amount for each expense ticked')
  run('bill-payment', { bills: parts }, parts.length === 1 ? 'Payment recorded' : `Payments recorded on ${parts.length} expenses`)
}
// Paying a cost already on a matter, such as one brought over from Clio.
const costId = ref<string | undefined>()
/** One cost pays the whole line, so picking it clears any expenses ticked above, and ticking one clears it. */
function pickCost(id: string) {
  costId.value = costId.value === id ? undefined : id
  if (costId.value) for (const k of Object.keys(billAmounts)) delete billAmounts[k]
}
watch(() => Object.keys(billAmounts).length, (n) => { if (n) costId.value = undefined })
function payCost() {
  const cost = props.line?.costs?.find(c => c.id === costId.value)
  if (!cost) return void (error.value = 'Choose the cost this paid')
  run('categorize', {
    payeeId: payeeId.value ?? null,
    paysExpenseId: cost.id,
    // The server posts it to client costs advanced (billable) or client costs paid (not billable).
    splits: [{ accountId: props.advanceAccountId, amountCents: total.value }],
    note: note.value || null
  }, 'Payment recorded')
}
// Every field starts afresh when another line is opened.
watch(() => [props.line?.id, props.start], () => {
  if (!props.line) return
  error.value = ''
  withSimilar.value = true
  mode.value = props.trust ? 'match' : props.start ?? 'split'
  invoiceSearch.value = ''
  askWriteOff.value = false
  for (const k of Object.keys(invoiceAmounts)) delete invoiceAmounts[k]
  const first = props.line.invoices[0]
  if (first) invoiceAmounts[first.id] = (first.balanceCents / 100).toFixed(2)
  billSearch.value = ''
  for (const k of Object.keys(billAmounts)) delete billAmounts[k]
  const owed = props.line.bills[0]
  if (owed) billAmounts[owed.id] = ((estimated(owed) ? total.value : owed.balanceCents) / 100).toFixed(2)
  else for (const b of props.line.billSet ?? []) billAmounts[b.id] = (b.balanceCents / 100).toFixed(2)
  costId.value = owed || props.line.billSet?.length ? undefined : props.line.costs?.[0]?.id
  method.value = guessPaymentMethod(props.line.description, props.line.bankType)
  const topUp = props.line.topUp
  parts.value = topUp
    ? [{ accountId: props.line.suggestedAccountId ?? undefined, amount: (topUp.arrivedCents / 100).toFixed(2) }, { accountId: topUp.feeAccountId, amount: (topUp.feeCents / 100).toFixed(2) }]
    : [{ accountId: props.line.suggestedAccountId ?? undefined, amount: (total.value / 100).toFixed(2) }]
  note.value = ''
  payeeId.value = props.line.payeeId ?? undefined
  onMatter.value = false
  matterId.value = undefined
  remember.value = false
  rememberText.value = ruleTextFrom(props.line.description)
  const sure = props.line.candidates.find(c => c.exact)
  picked.value = sure ? sure.together ?? [sure.lineId] : []
}, { immediate: true })
const left = computed(() => total.value - parts.value.reduce((n, p) => n + cents(p.amount), 0))
function addPart() {
  parts.value.push({ accountId: undefined, amount: left.value > 0 ? (left.value / 100).toFixed(2) : '' })
}
const pickedTotal = computed(() => (props.line?.candidates ?? []).filter(c => picked.value.includes(c.lineId)).reduce((n, c) => n + c.amountCents, 0))
/** What Wise kept from the one top-up ticked. Matching books it as a fee, so the top-up counts as the whole line. */
const pickedFee = computed(() => picked.value.length === 1 ? props.line?.candidates.find(c => c.lineId === picked.value[0])?.feeCents || 0 : 0)
const pickedFits = computed(() => !!picked.value.length && pickedTotal.value - pickedFee.value === total.value)
const toggle = (id: string) => picked.value = picked.value.includes(id) ? picked.value.filter(x => x !== id) : [...picked.value, id]

async function run(path: string, body: Record<string, unknown>, message: string, also: BankLine[] = []) {
  if (!props.line || busy.value) return
  busy.value = true
  error.value = ''
  const ids = [props.line.id]
  try {
    await $fetch(`/api/bank/transactions/${props.line.id}/${path}`, { method: 'POST', body })
    // Lines that look the same go to the same account and payee, each for its own amount.
    for (const l of also) {
      const split = (body.splits as { accountId: string }[])[0]!
      await $fetch(`/api/bank/transactions/${l.id}/categorize`, { method: 'POST', body: { payeeId: body.payeeId ?? null, splits: [{ accountId: split.accountId, amountCents: Math.abs(l.amountCents) }] } }).then(() => ids.push(l.id)).catch(() => {})
    }
    emit('done', ids.length > 1 ? `${ids.length} lines entered in the books` : message, ids)
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save this'
  }
  finally {
    busy.value = false
  }
}
function post() {
  if (parts.value.some(p => !p.accountId)) return void (error.value = 'Choose an account for every part')
  if (left.value !== 0) return void (error.value = `The parts are off by ${formatCents(Math.abs(left.value))}`)
  if (onMatter.value && !matterId.value) return void (error.value = 'Choose the matter this cost belongs to')
  run('categorize', {
    payeeId: payeeId.value ?? null,
    matterExpense: onMatter.value && parts.value.length === 1 ? { matterId: matterId.value, description: note.value || null } : null,
    splits: parts.value.map(p => ({ accountId: p.accountId, amountCents: cents(p.amount) })),
    note: note.value || null,
    remember: remember.value && parts.value.length === 1 ? rememberText.value : null
  }, 'Entered in the books', canDoSimilar.value && withSimilar.value ? props.similar ?? [] : [])
}
const canDoSimilar = computed(() => !!props.similar?.length && parts.value.length === 1 && !onMatter.value)
const leaveOut = () => run('ignore', { note: note.value || null }, 'Set aside')
const matchPicked = () => run('match', { lineIds: picked.value }, 'Matched')
/** The main action of whichever tab is showing, for the Enter key. */
function submit() {
  if (mode.value === 'split') post()
  else if (mode.value === 'invoice') { if (invoiceLeft.value === 0 && Object.keys(invoiceAmounts).length) payInvoices() }
  else if (mode.value === 'bill') { if (costId.value) payCost(); else if (billLeft.value === 0 && Object.keys(billAmounts).length) payBills() }
  else if (pickedFits.value) matchPicked()
}
defineExpose({ submit, leaveOut })

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string) => day.format(new Date(`${d}T00:00:00Z`))
const SOURCE: Record<string, string> = { trust: 'Trust', payment: 'Payment', manual: 'By hand', bank: 'Bank', bill: 'Expense', payroll: 'Payroll' }
</script>

<template>
  <aside v-if="line" class="rounded-lg border border-default bg-default" aria-label="Selected transaction">
    <header class="px-5 py-4 border-b border-default space-y-1">
      <div class="flex items-baseline gap-3">
        <h2 class="flex-1 min-w-0 truncate text-lg font-semibold text-highlighted">
          {{ bankDisplayName(line.description) }}
        </h2>
        <span class="text-xl font-semibold tabular-nums" :class="line.amountCents > 0 ? 'text-success' : 'text-highlighted'">{{ line.amountCents > 0 ? '+' : '−' }}{{ formatCents(total) }}</span>
        <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="xs" aria-label="Close" @click="emit('close')" />
      </div>
      <div class="text-xs text-muted">
        {{ date(line.postedOn) }} · {{ line.amountCents > 0 ? 'Money in' : 'Money out' }}{{ line.checkNumber ? ` · Check ${line.checkNumber}` : '' }}
      </div>
      <div class="text-xs text-muted font-mono break-words">
        {{ line.description }}
      </div>
    </header>
    <div class="p-5">
      <div class="space-y-4">
        <UTabs v-if="!trust" v-model="mode" :items="[{ label: 'Enter in the books', value: 'split' }, { label: `Already in the books (${line.candidates.length})`, value: 'match' }, ...(showInvoices ? [{ label: 'Pays an invoice', value: 'invoice' }] : []), ...(showBills ? [{ label: 'Pays an expense', value: 'bill' }] : [])]" :content="false" size="xs" />

        <form v-if="mode === 'split'" class="space-y-3" @submit.prevent="post">
          <div v-for="(p, i) in parts" :key="i" class="grid grid-cols-[1fr_7rem_2rem] gap-2 items-center">
            <PickOrAdd v-model="p.accountId" @created="emit('added')" kind="account" :account-type="line.amountCents > 0 ? 'income' : 'expense'" :items="accounts" placeholder="Choose an account" class="w-full" />
            <UInput v-model="p.amount" inputmode="decimal" :ui="{ base: 'text-right' }" :aria-label="`Amount, part ${i + 1}`" />
            <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="xs" :disabled="parts.length === 1" aria-label="Remove part" @click="parts.splice(i, 1)" />
          </div>
          <div class="flex items-center gap-3 text-sm">
            <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-split" label="Split across another account" @click="addPart" />
            <span class="flex-1" />
            <span :class="left === 0 ? 'text-success' : 'text-error'">{{ left === 0 ? 'Adds up' : `${formatCents(Math.abs(left))} ${left > 0 ? 'left to assign' : 'too much'}` }}</span>
          </div>
          <div v-if="canDoSimilar" class="rounded-md border border-success/30 bg-success/5 px-3 py-2.5 space-y-1.5 text-sm">
            <div class="font-medium text-success">
              {{ similar!.length === 1 ? '1 more line looks the same' : `${similar!.length} more lines look the same` }}
            </div>
            <ul class="text-xs text-muted space-y-0.5">
              <li v-for="s in similar!.slice(0, 4)" :key="s.id" class="flex gap-2">
                <span class="whitespace-nowrap">{{ date(s.postedOn) }}</span><span class="flex-1 truncate">{{ s.description }}</span><span class="tabular-nums">{{ s.amountCents > 0 ? '+' : '−' }}{{ formatCents(Math.abs(s.amountCents)) }}</span>
              </li>
              <li v-if="similar!.length > 4">
                and {{ similar!.length - 4 }} more
              </li>
            </ul>
            <UCheckbox v-model="withSimilar" :label="similar!.length === 1 ? 'Enter it the same way now' : 'Enter them the same way now'" />
          </div>
          <div class="grid gap-3">
            <UFormField :label="line.amountCents < 0 ? 'Paid to' : 'Received from'" hint="Optional">
              <PickOrAdd v-model="payeeId" @created="emit('added')" :kind="line.amountCents < 0 ? 'vendor' : 'contact'" :items="payees" placeholder="Search your contacts" clear virtualize class="w-full" />
            </UFormField>
            <UFormField label="Note" hint="Optional">
              <UInput v-model="note" class="w-full" />
            </UFormField>
          </div>
          <div v-if="line.amountCents < 0 && parts.length === 1" class="space-y-2">
            <UCheckbox v-model="onMatter" label="This is a cost for a client's matter" description="It is added to the matter as a billable cost, so it goes on the next invoice. The note becomes its description." />
            <PickOrAdd v-if="onMatter" v-model="matterId" @created="emit('added')" kind="matter" :items="matters" placeholder="Choose a matter" icon="i-lucide-briefcase" virtualize class="w-full" />
          </div>
          <div v-if="parts.length === 1" class="space-y-2">
            <div class="flex items-center gap-2">
              <UCheckbox v-model="remember" label="Remember this account for lines containing" class="flex-1" />
              <UButton color="neutral" variant="link" size="xs" icon="i-lucide-list-filter" label="Rule with more conditions" title="Make a rule with an amount range, money in or out, and more" @click="makeRule" />
            </div>
            <UInput v-if="remember" v-model="rememberText" size="sm" class="w-full" aria-label="Text to remember" />
          </div>
          <UAlert v-if="error" color="error" variant="subtle" :title="error" />
          <div class="flex items-center gap-2">
            <UButton type="submit" label="Enter and next" :loading="busy" :disabled="left !== 0" />
            <UButton color="neutral" variant="outline" icon="i-lucide-eye-off" label="Leave out" :disabled="busy" @click="leaveOut" />
            <span class="flex-1" />
            <UButton color="neutral" variant="ghost" label="Skip" @click="emit('skip')" />
          </div>
        </form>

        <div v-else-if="mode === 'invoice'" class="space-y-3">
          <p class="text-sm text-muted">
            Tick the invoice or invoices this deposit pays. The payment is recorded on each invoice, entered in the books, and tied to this deposit in one step.
          </p>
          <UInput v-model="invoiceSearch" icon="i-lucide-search" placeholder="Search by client, matter or invoice number" class="w-full" />
          <ul v-if="listed.length" class="divide-y divide-default rounded-md border border-default text-sm max-h-72 overflow-y-auto">
            <li v-for="i in listed" :key="i.id" class="flex items-center gap-3 px-3 py-2">
              <UCheckbox :model-value="i.id in invoiceAmounts" :aria-label="`Invoice ${i.number}`" @update:model-value="toggleInvoice(i)" />
              <span class="font-mono text-muted">{{ i.number }}</span>
              <span class="flex-1 min-w-0 truncate">{{ i.client }} <span class="text-muted">· {{ i.matter }}</span></span>
              <span class="tabular-nums text-muted whitespace-nowrap">owes {{ formatCents(i.balanceCents) }}</span>
              <UInput v-if="i.id in invoiceAmounts" v-model="invoiceAmounts[i.id]" size="sm" inputmode="decimal" class="w-28" :ui="{ base: 'text-right' }" :aria-label="`Amount for invoice ${i.number}`" />
              <UButton icon="i-lucide-eye" color="neutral" variant="ghost" size="xs" :aria-label="`See invoice ${i.number}`" title="See the invoice" @click="preview = { kind: 'invoice', id: i.id }" />
            </li>
          </ul>
          <p v-else class="text-sm">
            No unpaid invoices match.
          </p>
          <p v-if="shortInvoices.length" class="text-sm text-warning">
            {{ shortInvoices.length === 1 ? `This leaves ${formatCents(shortTotal)} owing on invoice ${shortInvoices[0]!.number ?? ''}.` : `This leaves ${formatCents(shortTotal)} owing on ${shortInvoices.length} invoices.` }}
            You'll be asked whether to write it off.
          </p>
          <UFormField label="How it was paid" class="w-48">
            <USelect v-model="method" :items="METHODS" class="w-full" />
          </UFormField>
          <UAlert v-if="error" color="error" variant="subtle" :title="error" />
          <div class="flex items-center gap-2 text-sm">
            <span :class="invoiceLeft === 0 ? 'text-success' : 'text-muted'">{{ invoiceLeft === 0 ? 'Adds up to the deposit' : invoiceLeft > 0 ? `${formatCents(invoiceLeft)} of the deposit left to assign` : `${formatCents(-invoiceLeft)} more than the deposit` }}</span>
            <span class="flex-1" />
            <UButton color="neutral" variant="ghost" label="Skip" @click="emit('skip')" />
            <UButton label="Record payment" :loading="busy" :disabled="invoiceLeft !== 0 || !Object.keys(invoiceAmounts).length" @click="payInvoices" />
          </div>
        </div>

        <div v-else-if="mode === 'bill'" class="space-y-3">
          <p class="text-sm text-muted">
            Tick the expense or expenses this paid. The payment is recorded on each, entered in the books, and tied to this line in one step. Expenses already marked paid are listed first. An expense in another currency is paid in full by the dollars given to it, and changed to that amount.
          </p>
          <p v-if="!line.bills.length && line.billSet?.length" class="flex items-start gap-2 rounded-md border border-info/40 bg-info/5 px-3 py-2 text-sm">
            <UIcon name="i-lucide-layers" class="size-4 mt-0.5 text-info shrink-0" />
            <span>{{ line.billSet.length }} expenses {{ new Set(line.billSet.map(b => b.vendorId)).size === 1 ? `from ${line.billSet[0]!.vendor}` : '' }} add up to this {{ line.billSet.some(b => b.markedPaidOn) ? 'and were marked paid together' : 'payment' }}, so they are ticked. Untick any it did not pay.</span>
          </p>
          <UInput v-model="billSearch" icon="i-lucide-search" placeholder="Search by vendor or their invoice number" class="w-full" />
          <ul v-if="billsListed.length" class="divide-y divide-default rounded-md border border-default text-sm max-h-72 overflow-y-auto">
            <li v-for="b in billsListed" :key="b.id" class="flex items-center gap-3 px-3 py-2">
              <UCheckbox :model-value="b.id in billAmounts" :aria-label="`Expense from ${b.vendor}`" @update:model-value="toggleBill(b)" />
              <span class="flex-1 min-w-0 truncate">{{ b.vendor }} <span v-if="b.number" class="text-muted">· No. {{ b.number }}</span><span v-if="b.markedPaidOn" class="text-muted"> · marked paid {{ date(b.markedPaidOn) }}</span><span v-else-if="b.dueOn" class="text-muted"> · due {{ date(b.dueOn) }}</span></span>
              <span class="tabular-nums text-muted whitespace-nowrap" :title="estimated(b) ? 'In another currency: the dollars are an estimate, and this payment sets what it cost' : undefined">
                <template v-if="b.currency && b.currency !== 'USD' && b.foreignTotal">{{ formatForeign(b.foreignTotal, b.currency) }}, {{ estimated(b) ? 'about ' : '' }}</template>owed {{ formatCents(b.balanceCents) }}
              </span>
              <UInput v-if="b.id in billAmounts" v-model="billAmounts[b.id]" size="sm" inputmode="decimal" class="w-28" :ui="{ base: 'text-right' }" :aria-label="`Amount for the expense from ${b.vendor}`" />
              <UButton icon="i-lucide-eye" color="neutral" variant="ghost" size="xs" :aria-label="`See the expense from ${b.vendor}`" title="See the expense" @click="preview = { kind: 'bill', id: b.id }" />
            </li>
          </ul>
          <p v-else-if="!line.costs?.length" class="text-sm">
            No unpaid expenses match. Add it under Accounting, Accounts payable, or use "Enter in the books".
          </p>
          <template v-if="line.costs?.length">
            <div class="text-xs font-medium text-muted uppercase tracking-wide pt-1">
              Other expenses on a matter for {{ formatCents(total) }}
            </div>
            <ul class="divide-y divide-default rounded-md border border-default text-sm">
              <li v-for="c in line.costs" :key="c.id" class="flex items-center gap-3 px-3 py-2">
                <UCheckbox :model-value="costId === c.id" :aria-label="`Expense on ${c.matter}`" @update:model-value="pickCost(c.id)" />
                <span class="flex-1 min-w-0">
                  <span class="block truncate">{{ c.matter }}<span class="text-muted"> · {{ c.description || 'Cost' }}</span></span>
                  <span class="block text-xs text-muted truncate">{{ [date(c.incurredOn), c.vendor, c.fromClio ? 'from Clio' : null, c.billable ? null : 'not billable'].filter(Boolean).join(' · ') }}</span>
                </span>
                <span class="tabular-nums text-muted whitespace-nowrap">{{ formatCents(c.amountCents) }}</span>
                <UButton icon="i-lucide-eye" color="neutral" variant="ghost" size="xs" :aria-label="`See the cost on ${c.matter}`" title="See the cost" @click="preview = { kind: 'cost', id: c.id }" />
              </li>
            </ul>
            <UFormField v-if="costId" label="Paid to" hint="Optional">
              <PickOrAdd v-model="payeeId" @created="emit('added')" :kind="line.amountCents < 0 ? 'vendor' : 'contact'" :items="payees" placeholder="Search your contacts" clear virtualize class="w-full" />
            </UFormField>
          </template>
          <UAlert v-if="error" color="error" variant="subtle" :title="error" />
          <div class="flex items-center gap-2 text-sm">
            <span v-if="!costId" :class="billLeft === 0 ? 'text-success' : 'text-muted'">{{ billLeft === 0 ? 'Adds up to the transaction' : billLeft > 0 ? `${formatCents(billLeft)} left to assign` : `${formatCents(-billLeft)} more than the transaction` }}</span>
            <span v-else class="text-success">Adds up to the transaction</span>
            <span class="flex-1" />
            <UButton color="neutral" variant="ghost" label="Skip" @click="emit('skip')" />
            <UButton v-if="costId" label="Record payment" :loading="busy" @click="payCost" />
            <UButton v-else label="Record payment" :loading="busy" :disabled="billLeft !== 0 || !Object.keys(billAmounts).length" @click="payBills" />
          </div>
        </div>

        <div v-else class="space-y-3">
          <p v-if="trust" class="text-sm text-muted">
            Tick the trust entry this bank line is. If it is not listed, record it on the matter in <NuxtLink to="/trust" class="text-primary underline">Trust</NuxtLink> first, then come back and match it.
          </p>
          <p v-else class="text-sm text-muted">
            Tick what this bank line is. Use this for a deposit of invoice payments, a transfer from trust, or a card payment, so the money is not counted twice.
          </p>
          <ul v-if="line.candidates.length" class="divide-y divide-default rounded-md border border-default text-sm">
            <li v-for="c in line.candidates" :key="c.lineId" class="flex items-center gap-3 px-3 py-2">
              <UCheckbox :model-value="picked.includes(c.lineId)" :aria-label="`Match ${c.memo}`" @update:model-value="toggle(c.lineId)" />
              <span class="text-muted whitespace-nowrap">{{ date(c.date) }}</span>
              <span class="flex-1 truncate">{{ c.memo }}</span>
              <UBadge color="neutral" variant="outline" size="sm" :label="SOURCE[c.source] ?? c.source" />
              <span class="tabular-nums">{{ formatCents(c.amountCents) }}</span>
              <UButton icon="i-lucide-eye" color="neutral" variant="ghost" size="xs" :aria-label="`See ${c.memo}`" title="See the entry" @click="preview = { kind: 'entry', id: c.entryId }" />
            </li>
          </ul>
          <p v-else class="text-sm">
            Nothing in the books near this date moves money the same way for this amount or less.
          </p>
          <p v-if="pickedFee" class="text-sm">
            Wise kept {{ formatCents(pickedFee) }} of this top-up. Matching also books that as a bank fee (6050).
          </p>
          <UAlert v-if="error" color="error" variant="subtle" :title="error" />
          <div class="flex items-center gap-2 text-sm">
            <span :class="pickedFits ? 'text-success' : 'text-muted'">{{ formatCents(pickedTotal - pickedFee) }} of {{ formatCents(total) }} chosen</span>
            <span class="flex-1" />
            <UButton v-if="trust" color="neutral" variant="ghost" icon="i-lucide-eye-off" label="Leave out" :disabled="busy" @click="leaveOut" />
            <UButton color="neutral" variant="ghost" label="Skip" @click="emit('skip')" />
            <UButton label="Match and next" :loading="busy" :disabled="!pickedFits" @click="matchPicked" />
          </div>
        </div>
      </div>
    </div>
    <BankItemPreview v-model:target="preview" />
    <UModal v-model:open="askWriteOff" title="Write off the difference?" :description="`The deposit is ${formatCents(shortTotal)} less than what ${shortInvoices.length === 1 ? 'the invoice owes' : 'the invoices owe'}.`">
      <template #body>
        <form class="space-y-4" @submit.prevent="recordInvoicePayment(true)">
          <ul class="divide-y divide-default rounded-md border border-default text-sm">
            <li v-for="i in shortInvoices" :key="i.id" class="flex items-baseline gap-3 px-3 py-2">
              <span class="font-mono text-muted">{{ i.number }}</span>
              <span class="flex-1 min-w-0 truncate">{{ i.client }}</span>
              <span class="tabular-nums text-muted whitespace-nowrap">{{ formatCents(i.payingCents) }} paid of {{ formatCents(i.balanceCents) }}</span>
              <span class="tabular-nums font-medium whitespace-nowrap">{{ formatCents(i.shortCents) }} short</span>
            </li>
          </ul>
          <p class="text-sm text-muted">
            Writing it off settles {{ shortInvoices.length === 1 ? 'the invoice' : 'these invoices' }}, so the client no longer owes the rest. Nothing extra goes in the books: on a cash basis, money that never came in was never income. Undoing this deposit takes the write-off back too.
          </p>
          <UFormField label="Reason (optional)">
            <UInput v-model="writeOffReason" class="w-full" placeholder="Paid short; the difference was written off" autofocus />
          </UFormField>
          <div class="flex flex-wrap justify-end gap-2">
            <UButton color="neutral" variant="ghost" label="Cancel" @click="askWriteOff = false" />
            <UButton color="neutral" variant="outline" :label="`No, leave ${formatCents(shortTotal)} owing`" @click="recordInvoicePayment(false)" />
            <UButton type="submit" :label="`Write off ${formatCents(shortTotal)}`" :loading="busy" />
          </div>
        </form>
      </template>
    </UModal>
  </aside>
</template>
