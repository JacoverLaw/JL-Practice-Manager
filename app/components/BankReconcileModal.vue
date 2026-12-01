<script setup lang="ts">
import { formatCents, parseDollars } from '#shared/practice'
import type { BankReconcileView } from '#shared/bank'

/** Check a bank account against its statement and record the result once they agree. */
const props = defineProps<{ account: { id: string, name: string, kind: string } | null }>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ saved: [] }>()

interface History { id: string, statementDate: string, statementBalanceCents: number, completedAt: string, by: string | null }
const form = reactive({ date: '', balance: '' })
const view = ref<BankReconcileView | null>(null)
const history = ref<History[]>([])
const busy = ref(false)
const error = ref('')
const card = computed(() => props.account?.kind === 'credit_card')

/** The last day of the month before this one: the statement most people have in hand. */
function lastMonthEnd() {
  const [y, m] = today().split('-').map(Number)
  return new Date(Date.UTC(y!, m! - 1, 0)).toISOString().slice(0, 10)
}
watch(open, (on) => {
  if (!on) return
  Object.assign(form, { date: lastMonthEnd(), balance: '' })
  view.value = null
  error.value = ''
  check()
})

const cents = computed(() => form.balance.trim() === '' ? null : parseDollars(form.balance))
async function check() {
  if (!props.account || !form.date) return
  error.value = ''
  try {
    const r = await $fetch<{ view: BankReconcileView, history: History[] }>(`/api/bank/accounts/${props.account.id}/reconcile`, { query: { date: form.date, balanceCents: cents.value ?? 0 } })
    view.value = r.view
    history.value = r.history
  }
  catch (e: any) {
    view.value = null
    error.value = e?.data?.statusMessage || 'Could not compare the statement'
  }
}
watch(() => [form.date, cents.value], check)

async function save() {
  if (!props.account || cents.value === null) return
  busy.value = true
  try {
    await $fetch(`/api/bank/accounts/${props.account.id}/reconcile`, { method: 'POST', body: { date: form.date, balanceCents: cents.value } })
    open.value = false
    emit('saved')
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not record this'
  }
  finally {
    busy.value = false
  }
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string) => day.format(new Date(`${d}T00:00:00Z`))
const signed = (c: number) => `${c < 0 ? '−' : '+'}${formatCents(Math.abs(c))}`
const booksOnly = computed(() => view.value?.items.filter(i => i.kind === 'books_only') ?? [])
const bankOnly = computed(() => view.value?.items.filter(i => i.kind === 'bank_only') ?? [])
</script>

<template>
  <UModal v-model:open="open" :title="`Reconcile ${account?.name ?? ''}`" description="Type the date and ending figure from the statement. The app compares it with the books and lists anything that explains a gap." :ui="{ content: 'sm:max-w-2xl' }">
    <template #body>
      <div class="space-y-4">
        <div class="grid grid-cols-2 gap-3">
          <UFormField label="Statement date">
            <UInput v-model="form.date" type="date" :max="today()" class="w-full" />
          </UFormField>
          <UFormField :label="card ? 'Balance owed on the statement' : 'Ending balance on the statement'">
            <UInput v-model="form.balance" inputmode="decimal" placeholder="0.00" class="w-full" />
          </UFormField>
        </div>
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />

        <template v-if="view">
          <dl class="rounded-md border border-default divide-y divide-default text-sm">
            <div class="flex px-3 py-2">
              <dt class="flex-1">
                {{ card ? 'Owed, by the books' : 'Balance in the books' }} on {{ date(view.date) }}
              </dt>
              <dd class="tabular-nums font-medium">
                {{ formatCents(view.booksCents) }}
              </dd>
            </div>
            <div class="flex px-3 py-2">
              <dt class="flex-1">
                What the statement should say
                <span class="text-muted">after the {{ view.items.length }} item{{ view.items.length === 1 ? '' : 's' }} below</span>
              </dt>
              <dd class="tabular-nums font-medium">
                {{ formatCents(view.expectedCents) }}
              </dd>
            </div>
            <div v-if="cents !== null" class="flex px-3 py-2" :class="view.agrees ? 'text-success' : 'text-error'">
              <dt class="flex-1 font-medium">
                {{ view.agrees ? 'The statement and the books agree' : 'Difference' }}
              </dt>
              <dd class="tabular-nums font-medium">
                {{ formatCents(Math.abs(view.differenceCents)) }}
              </dd>
            </div>
          </dl>

          <UAlert v-if="view.toReview" color="warning" variant="subtle" :title="`${view.toReview} bank line${view.toReview === 1 ? ' is' : 's are'} still waiting for review on or before this date`" description="They are allowed for below, but it is cleaner to deal with them first." />

          <div v-if="booksOnly.length">
            <h3 class="text-sm font-medium mb-1">
              In the books, not yet at the bank
            </h3>
            <ul class="divide-y divide-default rounded-md border border-default text-sm max-h-48 overflow-y-auto">
              <li v-for="(i, n) in booksOnly" :key="n" class="flex gap-3 px-3 py-1.5">
                <span class="text-muted whitespace-nowrap">{{ date(i.date) }}</span>
                <span class="flex-1 truncate">{{ i.label }}</span>
                <span class="tabular-nums">{{ signed(i.amountCents) }}</span>
              </li>
            </ul>
          </div>
          <div v-if="bankOnly.length">
            <h3 class="text-sm font-medium mb-1">
              At the bank, not yet in the books
            </h3>
            <ul class="divide-y divide-default rounded-md border border-default text-sm max-h-48 overflow-y-auto">
              <li v-for="(i, n) in bankOnly" :key="n" class="flex gap-3 px-3 py-1.5">
                <span class="text-muted whitespace-nowrap">{{ date(i.date) }}</span>
                <span class="flex-1 truncate">{{ i.label }}</span>
                <span class="tabular-nums">{{ signed(i.amountCents) }}</span>
              </li>
            </ul>
          </div>
          <p v-if="cents !== null && !view.agrees" class="text-sm text-muted">
            A difference usually means the bank file does not reach back to the start of the books, a line was entered twice instead of matched, or an old entry in the books never reached the bank.
          </p>
        </template>

        <div v-if="history.length" class="text-sm">
          <h3 class="font-medium mb-1">
            Recorded before
          </h3>
          <ul class="text-muted">
            <li v-for="h in history.slice(0, 4)" :key="h.id">
              {{ date(h.statementDate) }}: {{ formatCents(h.statementBalanceCents) }}{{ h.by ? `, by ${h.by}` : '' }}
            </li>
          </ul>
        </div>

        <div class="flex justify-end gap-2">
          <UButton color="neutral" variant="ghost" label="Close" @click="open = false" />
          <UButton label="Record reconciliation" :loading="busy" :disabled="!view?.agrees || cents === null" @click="save" />
        </div>
      </div>
    </template>
  </UModal>
</template>
