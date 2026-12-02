<script setup lang="ts">
import { formatCents } from '#shared/practice'
import type { BankLine } from '~/components/BankLineModal.vue'
import { guessPaymentMethod } from '#shared/bank'

/** The bank and card: bring in transactions, then enter each in the books, match it to what is already there, or set it aside. */
const emit = defineEmits<{ changed: [] }>()
const toast = useToast()

const { data: setup, refresh: refreshSetup } = await useFetch('/api/bank')
const accountId = ref<string | undefined>(setup.value?.accounts[0]?.id)
const account = computed(() => setup.value?.accounts.find(a => a.id === accountId.value) ?? null)
const isTrust = computed(() => account.value?.kind === 'trust')
const view = ref<'new' | 'done' | 'ignored'>('new')
const { data: lines, refresh: refreshLines, status } = await useFetch<BankLine[]>('/api/bank/transactions', {
  query: computed(() => ({ bankAccountId: accountId.value, status: view.value })),
  immediate: !!accountId.value,
  default: () => []
})
async function reload() {
  await Promise.all([refreshSetup(), refreshLines()])
  emit('changed')
}

// Trust accounts change only through Trust, and a bank account cannot be its own category.
const choices = computed(() => (setup.value?.ledger ?? [])
  .filter(a => !a.archived && a.systemKey !== 'trust_bank' && a.systemKey !== 'client_trust_funds' && a.id !== account.value?.ledgerAccountId)
  .map(a => ({ id: a.id, label: `${a.code} ${a.name}` })))

/** The account chosen on each row; starts as what a rule suggests. */
const chosen = reactive<Record<string, string | undefined>>({})
watch(lines, (rows) => {
  for (const r of rows ?? []) if (!chosen[r.id]) chosen[r.id] = r.suggestedAccountId ?? undefined
}, { immediate: true })

const busy = ref<string | null>(null)
async function act(id: string, path: string, body: Record<string, unknown>, message: string) {
  busy.value = id
  try {
    await $fetch(`/api/bank/transactions/${id}/${path}`, { method: 'POST', body })
    toast.add({ title: message, color: 'success' })
    await reload()
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not do that', color: 'error' })
  }
  finally {
    busy.value = null
  }
}
const post = (l: BankLine) => act(l.id, 'categorize', { splits: [{ accountId: chosen[l.id], amountCents: Math.abs(l.amountCents) }] }, 'Entered in the books')
const exact = (l: BankLine) => l.candidates.find(c => c.exact)
const match = (l: BankLine) => act(l.id, 'match', { lineIds: [exact(l)!.lineId] }, 'Matched')
const payInvoice = (l: BankLine) => act(l.id, 'invoice-payment', { invoices: [{ invoiceId: l.invoices[0]!.id, amountCents: l.amountCents }], method: guessPaymentMethod(l.description, l.bankType) }, `Payment recorded on invoice ${l.invoices[0]!.number ?? ''}`)

const payBill = (l: BankLine) => act(l.id, 'bill-payment', { bills: [{ billId: l.bills[0]!.id, amountCents: -l.amountCents }] }, `Payment recorded on the bill from ${l.bills[0]!.vendor}`)

const suggested = computed(() => (lines.value ?? []).filter(l => view.value === 'new' && l.suggestedAccountId && chosen[l.id] === l.suggestedAccountId && !exact(l) && !l.invoices.length && !l.bills.length))
async function acceptAll() {
  busy.value = 'all'
  try {
    const r = await $fetch('/api/bank/transactions/accept', { method: 'POST', body: { ids: suggested.value.map(l => l.id) } })
    toast.add({ title: `${r.posted} entered in the books`, color: 'success' })
    await reload()
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not do that', color: 'error' })
  }
  finally {
    busy.value = null
  }
}

const importOpen = ref(false)
async function imported(added: number) {
  view.value = 'new'
  toast.add({ title: `${added} transaction${added === 1 ? '' : 's'} brought in`, color: 'success' })
  await reload()
}
const reconcileOpen = ref(false)
function reconciled() {
  toast.add({ title: 'Reconciliation recorded', color: 'success' })
}
const lineOpen = ref(false)
const current = ref<BankLine | null>(null)
const start = ref<'split' | 'match' | 'invoice' | 'bill'>('split')
function openLine(l: BankLine, at: 'split' | 'match' | 'invoice' | 'bill' = 'split') {
  current.value = l
  start.value = at
  lineOpen.value = true
}
async function lineDone(message: string) {
  toast.add({ title: message, color: 'success' })
  await reload()
}
async function removeRule(id: string) {
  await $fetch(`/api/bank/rules/${id}`, { method: 'DELETE' })
  await reload()
}

const payeeName = (id: string | null) => id ? setup.value?.payees.find(p => p.id === id)?.label : undefined

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string) => day.format(new Date(`${d}T00:00:00Z`))
const VIEWS = [{ label: 'To review', value: 'new' }, { label: 'Done', value: 'done' }, { label: 'Left out', value: 'ignored' }]
</script>

<template>
  <div class="max-w-5xl space-y-4">
    <div class="grid sm:grid-cols-3 gap-3">
      <button
        v-for="a in setup?.accounts ?? []"
        :key="a.id"
        type="button"
        class="rounded-lg border px-4 py-3 text-left transition-colors"
        :class="a.id === accountId ? 'border-primary bg-primary/5' : 'border-default hover:bg-elevated/50'"
        :aria-pressed="a.id === accountId"
        @click="accountId = a.id"
      >
        <div class="flex items-center gap-2">
          <UIcon :name="a.kind === 'credit_card' ? 'i-lucide-credit-card' : a.kind === 'trust' ? 'i-lucide-shield' : 'i-lucide-landmark'" class="text-muted" />
          <span class="font-medium flex-1">{{ a.name }}</span>
          <UBadge v-if="a.toReview" color="warning" variant="subtle" size="sm" :label="`${a.toReview} to review`" />
        </div>
        <div class="mt-1 text-sm text-muted">
          {{ a.kind === 'credit_card' ? 'Owed, by the books' : a.kind === 'trust' ? 'Held for clients, by the books' : 'Balance, by the books' }}:
          <span class="tabular-nums text-default font-medium">{{ formatCents(a.booksCents) }}</span>
          <span v-if="a.latest"> · through {{ date(a.latest) }}</span>
        </div>
      </button>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <UTabs v-model="view" :items="VIEWS" :content="false" size="xs" />
      <span class="flex-1" />
      <UButton v-if="suggested.length" color="neutral" variant="subtle" icon="i-lucide-check-check" :label="`Accept ${suggested.length} suggestion${suggested.length === 1 ? '' : 's'}`" :loading="busy === 'all'" @click="acceptAll" />
      <UButton v-if="isTrust" color="neutral" variant="subtle" icon="i-lucide-scale" label="Reconcile in Trust" to="/trust?tab=reconcile" />
      <UButton v-else color="neutral" variant="subtle" icon="i-lucide-scale" label="Reconcile" :disabled="!account" @click="reconcileOpen = true" />
      <UButton icon="i-lucide-upload" label="Bring in a file" :disabled="!account" @click="importOpen = true" />
    </div>

    <UAlert v-if="isTrust" color="neutral" variant="subtle" icon="i-lucide-shield" title="Trust lines are matched, never entered here" description="Record each deposit and payment on its matter in Trust. Then match the bank's line to it here, so every dollar stays tied to a client." />

    <UCard :ui="{ body: 'p-0 sm:p-0' }">
      <ul v-if="lines?.length" class="divide-y divide-default text-sm">
        <li v-for="l in lines" :key="l.id" class="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
          <span class="text-muted whitespace-nowrap w-24">{{ date(l.postedOn) }}</span>
          <span class="flex-1 min-w-48 truncate" :title="l.description">{{ l.description }}<span v-if="l.checkNumber" class="text-muted"> · Check {{ l.checkNumber }}</span></span>
          <span class="w-28 text-right tabular-nums font-medium" :class="l.amountCents > 0 ? 'text-success' : ''">{{ l.amountCents > 0 ? '+' : '−' }}{{ formatCents(Math.abs(l.amountCents)) }}</span>

          <template v-if="view === 'new'">
            <div v-if="exact(l)" class="flex items-center gap-2 w-full sm:w-auto sm:min-w-96">
              <span class="flex-1 truncate text-muted" :title="exact(l)!.memo"><UIcon name="i-lucide-link" class="align-text-bottom" /> {{ exact(l)!.memo }}</span>
              <UButton size="xs" label="Match" :loading="busy === l.id" @click="match(l)" />
              <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-ellipsis" :aria-label="`More for ${l.description}`" @click="openLine(l, 'match')" />
            </div>
            <div v-else-if="l.invoices.length" class="flex items-center gap-2 w-full sm:w-auto sm:min-w-96 sm:max-w-xl min-w-0">
              <span class="flex-1 truncate text-muted" :title="`${l.invoices[0]!.client} · ${l.invoices[0]!.matter}`"><UIcon name="i-lucide-receipt" class="align-text-bottom" /> Unpaid invoice {{ l.invoices[0]!.number }} · {{ l.invoices[0]!.client }}<span v-if="l.invoices.length > 1"> (and {{ l.invoices.length - 1 }} more for this amount)</span></span>
              <UButton size="xs" label="Record payment" :loading="busy === l.id" @click="l.invoices.length > 1 ? openLine(l, 'invoice') : payInvoice(l)" />
              <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-ellipsis" :aria-label="`More for ${l.description}`" @click="openLine(l, 'invoice')" />
            </div>
            <div v-else-if="l.bills.length" class="flex items-center gap-2 w-full sm:w-auto sm:min-w-96 sm:max-w-xl min-w-0">
              <span class="flex-1 truncate text-muted" :title="l.bills[0]!.vendor"><UIcon name="i-lucide-file-text" class="align-text-bottom" /> Unpaid bill from {{ l.bills[0]!.vendor }}<span v-if="l.bills[0]!.number"> · No. {{ l.bills[0]!.number }}</span><span v-if="l.bills.length > 1"> (and {{ l.bills.length - 1 }} more for this amount)</span></span>
              <UButton size="xs" label="Record payment" :loading="busy === l.id" @click="l.bills.length > 1 ? openLine(l, 'bill') : payBill(l)" />
              <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-ellipsis" :aria-label="`More for ${l.description}`" @click="openLine(l, 'bill')" />
            </div>
            <div v-else-if="isTrust" class="flex items-center gap-2 w-full sm:w-auto sm:min-w-96">
              <span class="flex-1 truncate text-muted">No trust entry for this amount yet</span>
              <UButton size="xs" color="neutral" variant="subtle" label="Find it" @click="openLine(l, 'match')" />
            </div>
            <div v-else class="flex items-center gap-2 w-full sm:w-auto sm:min-w-96">
              <USelectMenu v-model="chosen[l.id]" :items="choices" value-key="id" placeholder="Choose an account" size="sm" class="flex-1 min-w-0" :aria-label="`Account for ${l.description}`" />
              <UButton size="xs" label="Enter" :disabled="!chosen[l.id]" :loading="busy === l.id" @click="post(l)" />
              <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-ellipsis" :aria-label="`More for ${l.description}`" @click="openLine(l)" />
            </div>
          </template>
          <template v-else>
            <span class="w-full sm:w-auto sm:min-w-72 flex-1 truncate text-muted">
              <UBadge v-if="l.status === 'matched'" color="neutral" variant="outline" size="sm" label="Matched" class="mr-1" />{{ l.postedTo.join(', ') }}{{ payeeName(l.payeeId) ? ` · ${payeeName(l.payeeId)}` : '' }}{{ l.expenseId ? ' · on a matter' : '' }}{{ l.note ? ` (${l.note})` : '' }}
            </span>
            <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-undo-2" label="Undo" :loading="busy === l.id" @click="act(l.id, 'undo', {}, 'Back in the review list')" />
          </template>
        </li>
      </ul>
      <p v-else-if="status !== 'pending'" class="px-4 py-6 text-sm text-muted">
        {{ view === 'new' ? (account?.latest ? 'Nothing left to review. Bring in a newer file when the bank has more.' : 'Nothing here yet. Download the activity file from the bank and bring it in.') : view === 'done' ? 'Nothing has been entered or matched yet.' : 'Nothing has been left out.' }}
      </p>
    </UCard>

    <UCard v-if="setup?.rules.length && !isTrust" :ui="{ body: 'p-0 sm:p-0' }">
      <template #header>
        <h2 class="font-semibold">
          Remembered choices
        </h2>
      </template>
      <ul class="divide-y divide-default text-sm">
        <li v-for="r in setup.rules" :key="r.id" class="flex items-center gap-3 px-4 py-2">
          <span class="flex-1">Description contains <span class="font-medium">"{{ r.contains }}"</span><span v-if="r.bankAccount" class="text-muted"> on {{ r.bankAccount }}</span></span>
          <span v-if="r.payee" class="text-muted">{{ r.payee }}</span>
          <span class="text-muted">{{ r.accountCode }} {{ r.accountName }}</span>
          <UButton icon="i-lucide-trash-2" color="neutral" variant="ghost" size="xs" :aria-label="`Forget ${r.contains}`" @click="removeRule(r.id)" />
        </li>
      </ul>
    </UCard>

    <BankImportModal v-model:open="importOpen" :account="account" @saved="imported" />
    <BankReconcileModal v-model:open="reconcileOpen" :account="account" @saved="reconciled" />
    <BankLineModal v-model:open="lineOpen" :line="current" :accounts="choices" :payees="setup?.payees ?? []" :matters="setup?.matters ?? []" :start="start" :trust="isTrust" :open-invoices="setup?.openInvoices ?? []" :open-bills="setup?.openBills ?? []" :advance-account-id="setup?.ledger.find(a => a.systemKey === 'client_costs_advanced')?.id" :can-pay-invoices="account?.kind === 'checking'" @done="lineDone" />
  </div>
</template>
