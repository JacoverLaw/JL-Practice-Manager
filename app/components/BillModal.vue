<script setup lang="ts">
import { formatCents, parseDollars } from '#shared/practice'
import { billState } from '#shared/bills'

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
  totalCents: number, paidCents: number, status: string
  lines: { id: string, accountId: string, account: string, code: string, description: string, amountCents: number, matterId: string | null, matter: string | null, invoiced: boolean }[]
  payments: { id: string, paidOn: string, amountCents: number, reference: string | null, from: string, bankTransactionId: string | null, matched: boolean }[]
}
interface Line { accountId: string | undefined, description: string, amount: string, matterId: string | undefined }
const bill = ref<Loaded | null>(null)
const editing = ref(false)
const form = reactive({ vendorId: undefined as string | undefined, number: '', billedOn: '', dueOn: '', memo: '', lines: [] as Line[] })
const pay = reactive({ show: false, paidOn: '', amount: '', bankAccountId: undefined as string | undefined, reference: '' })
const busy = ref(false)
const loading = ref(false)
const error = ref('')
const confirmVoid = ref(false)
const now = computed(() => props.today)

const blank = (): Line => ({ accountId: undefined, description: '', amount: '', matterId: undefined })
function startPay() {
  if (!bill.value) return
  Object.assign(pay, { show: true, paidOn: now.value, amount: ((bill.value.totalCents - bill.value.paidCents) / 100).toFixed(2), bankAccountId: props.sources[0]?.id, reference: '' })
}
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
  bill.value = null
  if (props.billId) {
    editing.value = false
    await load()
    if (props.paying && bill.value && (bill.value as Loaded).status === 'open') startPay()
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

const cents = (v: string) => parseDollars(v) ?? 0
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
  if (await run(() => (id ? $fetch<unknown>(`/api/bills/${id}` as string, { method: 'PUT', body }) : $fetch('/api/bills', { method: 'POST', body })), id ? 'Bill saved' : 'Bill entered', !id)) editing.value = false
}
async function recordPayment() {
  if (!pay.bankAccountId) return void (error.value = 'Choose what it was paid from')
  if (await run(() => $fetch(`/api/bills/${bill.value!.id}/payments`, {
    method: 'POST', body: { paidOn: pay.paidOn, amountCents: cents(pay.amount), bankAccountId: pay.bankAccountId, reference: pay.reference || null }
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
              <span class="flex-1 truncate">From {{ p.from }}<span v-if="p.reference" class="text-muted"> · {{ p.reference }}</span></span>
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
          <div class="grid sm:grid-cols-4 gap-3">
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
          </div>
          <p class="text-xs text-muted">
            Use this for a check you wrote or a payment not yet in the bank feed. When the bank's line arrives, match it to this payment. If the line is already on the Bank tab, record the payment from there instead.
          </p>
          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" label="Cancel" @click="pay.show = false" />
            <UButton type="submit" label="Record payment" :loading="busy" />
          </div>
        </form>

        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <div v-if="confirmVoid" class="flex items-center gap-2 text-sm">
          <span class="flex-1">Void this bill? It stays on record, and any cost it put on a matter is taken back off.</span>
          <UButton color="neutral" variant="ghost" label="Keep it" @click="confirmVoid = false" />
          <UButton color="error" label="Void bill" :loading="busy" @click="voidBill" />
        </div>
        <div v-else class="flex items-center gap-2">
          <UButton v-if="canChange" color="neutral" variant="ghost" icon="i-lucide-ban" label="Void" @click="confirmVoid = true" />
          <UButton v-if="canChange" color="neutral" variant="ghost" icon="i-lucide-pencil" label="Change" @click="editing = true" />
          <span v-else-if="bill.status !== 'void'" class="text-xs text-muted">Remove its payments to change or void this bill.</span>
          <span class="flex-1" />
          <UButton color="neutral" variant="ghost" label="Close" @click="open = false" />
          <UButton v-if="bill.status === 'open' && !pay.show" icon="i-lucide-banknote" label="Record payment" @click="startPay" />
        </div>
      </div>
    </template>
  </UModal>
</template>
