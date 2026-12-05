<script setup lang="ts">
import { watchDebounced } from '@vueuse/core'
import type { DataColumn } from '~/utils/table'
import { ENTRY_STATES, formatHours } from '#shared/time'
import { formatCents } from '#shared/practice'
import type { TimeEntryRow } from '~/components/TimeEntryForm.vue'
import type { ExpenseRow } from '~/components/ExpenseForm.vue'

/**
 * Time entries and expenses in one list, with totals, filters, add and edit.
 * With `matterId` it shows that matter only and drops the client and matter
 * filters.
 */
const props = defineProps<{ matterId?: string }>()
const emit = defineEmits<{ changed: [] }>()

interface Shared { matterNumber: string, matterTitle: string, clientId: string, clientName: string, billedInClio?: boolean, invoiceId?: string | null }
interface TimeRow extends TimeEntryRow, Shared { valueCents: number }
interface CostRow extends ExpenseRow, Shared { vendorName: string | null, billDueOn?: string | null }
interface Row extends Shared {
  key: string
  type: 'time' | 'expense'
  date: string
  matterId: string
  description: string
  detail: string
  minutes: number | null
  rateCents: number | null
  amountCents: number
  billable: boolean
  state: string
  time?: TimeRow
  cost?: CostRow
}

// What to show
const show = ref<'all' | 'time' | 'expenses'>('all')
type Range = 'week' | 'month' | 'last-month' | 'year' | 'all' | 'custom'
const range = ref<Range>(props.matterId ? 'all' : 'week')
const customFrom = ref('')
const customTo = ref('')
const clientId = ref<string>()
const pickedMatter = ref<string>()
const state = ref<'any' | typeof ENTRY_STATES[number]['value']>('any')
const q = ref('')
const qSent = ref('')
watchDebounced(q, v => qSent.value = v.trim(), { debounce: 250 })

const iso = (d: Date) => d.toLocaleDateString('en-CA')
const bounds = computed<{ from?: string, to?: string }>(() => {
  const now = new Date()
  const ok = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : undefined
  switch (range.value) {
    case 'week': {
      // Weeks run Monday to Sunday.
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7))
      return { from: iso(start), to: iso(new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6)) }
    }
    case 'month': return { from: iso(new Date(now.getFullYear(), now.getMonth(), 1)), to: iso(new Date(now.getFullYear(), now.getMonth() + 1, 0)) }
    case 'last-month': return { from: iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: iso(new Date(now.getFullYear(), now.getMonth(), 0)) }
    case 'year': return { from: `${now.getFullYear()}-01-01`, to: `${now.getFullYear()}-12-31` }
    case 'custom': return { from: ok(customFrom.value), to: ok(customTo.value) }
    default: return {}
  }
})
const RANGES = [
  { label: 'This week', value: 'week' }, { label: 'This month', value: 'month' }, { label: 'Last month', value: 'last-month' },
  { label: 'This year', value: 'year' }, { label: 'All dates', value: 'all' }, { label: 'Custom dates', value: 'custom' }
]
const STATES = [{ label: 'Any status', value: 'any' }, ...ENTRY_STATES]

const { options: matterOptions, load: loadMatters } = useMatterOptions()
if (!props.matterId) onMounted(() => loadMatters().catch(() => {}))
const clientItems = computed(() => {
  const seen = new Map<string, string>()
  for (const m of matterOptions.value) seen.set(m.clientId, m.clientName)
  return [...seen].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }))
})
const matterItems = computed(() => clientId.value
  ? matterOptions.value.filter(m => m.clientId === clientId.value).map(m => ({ ...m, label: m.title }))
  : matterOptions.value)
watch(clientId, (id) => {
  if (pickedMatter.value && id && matterOptions.value.find(m => m.id === pickedMatter.value)?.clientId !== id) pickedMatter.value = undefined
})

const filtered = computed(() => !!(clientId.value || pickedMatter.value || qSent.value || state.value !== 'any'))
function clearFilters() {
  clientId.value = undefined
  pickedMatter.value = undefined
  state.value = 'any'
  q.value = ''
  qSent.value = ''
}

const query = computed(() => ({
  matterId: props.matterId ?? pickedMatter.value,
  clientId: props.matterId ? undefined : clientId.value,
  q: qSent.value || undefined,
  state: state.value === 'any' ? undefined : state.value,
  from: bounds.value.from,
  to: bounds.value.to
}))
const { data: time, refresh: refreshTime, status: timeStatus } = await useFetch<{ rows: TimeRow[], totals: { minutes: number, billableMinutes: number, valueCents: number } }>('/api/time-entries', { query })
const { data: costs, refresh: refreshCosts, status: costStatus } = await useFetch<{ rows: CostRow[], totals: { amountCents: number, billableCents: number } }>('/api/expenses', { query })

// Bumped when a timer is logged elsewhere on the screen.
const timeChanged = useState('time-changed', () => 0)
watch(timeChanged, () => refreshTime())

const stateOf = (r: { billable: boolean, billedInClio?: boolean, invoiceId?: string | null }) =>
  r.invoiceId ? 'On an invoice' : r.billedInClio ? 'Billed in Clio' : r.billable ? 'Unbilled' : 'Not billable'

const short = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
/** Where an expense paid to a vendor stands: not paid yet, marked paid, or paid. */
function paidState(r: CostRow) {
  if (r.billStatus === 'open') return r.billDueOn ? `Not paid yet, due ${short.format(new Date(`${r.billDueOn}T00:00:00Z`))}` : 'Not paid yet'
  if (r.billStatus === 'waiting') return 'Paid, waiting for the bank'
  return null
}

const rows = computed<Row[]>(() => {
  const t: Row[] = show.value === 'expenses'
    ? []
    : (time.value?.rows ?? []).map(r => ({
        key: `t${r.id}`, type: 'time', date: r.workedOn, matterId: r.matterId, matterNumber: r.matterNumber, matterTitle: r.matterTitle,
        clientId: r.clientId, clientName: r.clientName, description: r.description, detail: '', minutes: r.minutes, rateCents: r.rateCents ?? null,
        amountCents: r.valueCents, billable: r.billable, billedInClio: r.billedInClio, invoiceId: r.invoiceId, state: stateOf(r), time: r
      }))
  const c: Row[] = show.value === 'time'
    ? []
    : (costs.value?.rows ?? []).map(r => ({
        key: `e${r.id}`, type: 'expense', date: r.incurredOn, matterId: r.matterId, matterNumber: r.matterNumber, matterTitle: r.matterTitle,
        clientId: r.clientId, clientName: r.clientName, description: r.description || r.category || '',
        detail: [r.description ? r.category : null, r.vendorName, r.kind === 'hard' ? 'Hard cost' : 'Soft cost', paidState(r)].filter(Boolean).join(' · '),
        minutes: null, rateCents: null, amountCents: r.amountCents, billable: r.billable, billedInClio: r.billedInClio, invoiceId: r.invoiceId, state: stateOf(r), cost: r
      }))
  return [...t, ...c].sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0)
})

const { startFor } = useTimers()
const startTimer = () => startFor(props.matterId ?? pickedMatter.value ?? null)

const editingTime = ref<TimeRow | null | 'new'>(null)
const editingCost = ref<CostRow | null | 'new'>(null)
const timeOpen = computed({ get: () => !!editingTime.value, set: (v) => { if (!v) editingTime.value = null } })
const costOpen = computed({ get: () => !!editingCost.value, set: (v) => { if (!v) editingCost.value = null } })
// An expense paid to a vendor opens in the full expense window; others (soft costs, ones from the bank or Clio) in the short form.
const vendorExpense = ref<string | null>(null)
const vendorOpen = ref(false)
function openExpense(billId: string | null) {
  vendorExpense.value = billId
  vendorOpen.value = true
}
function edit(r: Row) {
  if (r.time) editingTime.value = r.time
  else if (r.cost?.billId) openExpense(r.cost.billId)
  else if (r.cost) editingCost.value = r.cost
}
const toast = useToast()
async function vendorDone(message: string) {
  toast.add({ title: message, color: 'success' })
  await refreshCosts()
  emit('changed')
}
async function savedTime() {
  editingTime.value = null
  await refreshTime()
  emit('changed')
}
async function savedCost() {
  editingCost.value = null
  await refreshCosts()
  emit('changed')
}

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const right = { class: { th: 'text-right', td: 'text-right tabular-nums' } }
const columns = computed<DataColumn<Row>[]>(() => [
  { accessorKey: 'date', header: 'Date', cell: ({ row }) => date.format(new Date(row.original.date)) },
  { id: 'type', accessorFn: r => r.type === 'time' ? 'Time' : 'Expense', header: 'Type' },
  ...(props.matterId
    ? []
    : [
        { accessorKey: 'clientName', header: 'Client' },
        { accessorKey: 'matterTitle', header: 'Matter' }
      ] as DataColumn<Row>[]),
  { accessorKey: 'description', header: 'Description' },
  { id: 'minutes', accessorFn: r => r.minutes ?? undefined, header: 'Hours', meta: right, cell: ({ row }) => row.original.minutes === null ? '' : formatHours(row.original.minutes) },
  { id: 'rate', accessorFn: r => r.rateCents ?? undefined, header: 'Rate', meta: right, hidden: true, cell: ({ row }) => row.original.rateCents ? formatCents(row.original.rateCents) : '' },
  { accessorKey: 'amountCents', header: 'Amount', meta: right },
  { accessorKey: 'state', header: 'Status' }
])
const STATE_COLOR: Record<string, 'neutral' | 'primary' | 'success'> = { 'On an invoice': 'primary', 'Unbilled': 'success' }
</script>

<template>
  <div class="space-y-4">
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div class="rounded-lg border border-default px-4 py-3">
        <div class="text-xs text-muted">
          Hours
        </div>
        <div class="text-xl font-semibold tabular-nums">
          {{ formatHours(time?.totals.minutes ?? 0) }}
        </div>
      </div>
      <div class="rounded-lg border border-default px-4 py-3">
        <div class="text-xs text-muted">
          Billable hours
        </div>
        <div class="text-xl font-semibold tabular-nums">
          {{ formatHours(time?.totals.billableMinutes ?? 0) }}
        </div>
      </div>
      <div class="rounded-lg border border-default px-4 py-3">
        <div class="text-xs text-muted">
          Billable time
        </div>
        <div class="text-xl font-semibold tabular-nums">
          {{ formatCents(time?.totals.valueCents ?? 0) }}
        </div>
      </div>
      <div class="rounded-lg border border-default px-4 py-3">
        <div class="text-xs text-muted">
          Billable expenses
        </div>
        <div class="text-xl font-semibold tabular-nums">
          {{ formatCents(costs?.totals.billableCents ?? 0) }}
        </div>
      </div>
    </div>


    <div class="flex flex-wrap items-center gap-2">
      <UTabs
        v-model="show"
        :items="[{ label: `All (${(time?.rows.length ?? 0) + (costs?.rows.length ?? 0)})`, value: 'all' }, { label: `Time (${time?.rows.length ?? 0})`, value: 'time' }, { label: `Expenses (${costs?.rows.length ?? 0})`, value: 'expenses' }]"
        :content="false"
        size="sm"
      />
      <span class="flex-1" />
      <UButton v-if="!matterId" color="neutral" variant="outline" icon="i-lucide-mail-search" label="Capture time" to="/time/capture" />
      <UButton color="neutral" variant="outline" icon="i-lucide-timer" label="Start timer" @click="startTimer" />
      <UButton color="neutral" variant="outline" icon="i-lucide-receipt" label="Add expense" @click="openExpense(null)" />
      <UButton icon="i-lucide-plus" label="Add time" @click="editingTime = 'new'" />
    </div>

    <DataTable
      :name="matterId ? 'entries-matter' : 'entries'"
      :data="rows"
      :columns="columns"
      :loading="timeStatus === 'pending' || costStatus === 'pending'"
      @select="(_e, row) => edit(row.original)"
    >
      <template #toolbar>
        <UInput v-model="q" icon="i-lucide-search" placeholder="Search descriptions, clients, matters" class="w-64" aria-label="Search" />
        <USelectMenu
          v-if="!matterId"
          v-model="clientId"
          :items="clientItems"
          value-key="id"
          placeholder="Any client"
          icon="i-lucide-building-2"
          clear
          class="w-52"
          aria-label="Client"
        />
        <USelectMenu
          v-if="!matterId"
          v-model="pickedMatter"
          :items="matterItems"
          :filter-fields="MATTER_FILTER_FIELDS"
          value-key="id"
          placeholder="Any matter"
          icon="i-lucide-briefcase"
          clear
          class="w-60"
          aria-label="Matter"
        />
        <USelect v-model="range" :items="RANGES" icon="i-lucide-calendar" class="w-40" aria-label="Dates" />
        <template v-if="range === 'custom'">
          <UInput v-model="customFrom" type="date" aria-label="From date" />
          <span class="text-muted text-sm">to</span>
          <UInput v-model="customTo" type="date" aria-label="To date" />
        </template>
        <USelect v-model="state" :items="STATES" class="w-40" aria-label="Status" />
        <UButton v-if="filtered" color="neutral" variant="ghost" size="xs" icon="i-lucide-x" label="Clear filters" @click="clearFilters" />
      </template>
      <template #type-cell="{ row }">
        <span class="inline-flex items-center gap-1.5 text-muted">
          <UIcon :name="row.original.type === 'time' ? 'i-lucide-clock' : 'i-lucide-receipt'" class="size-4" />
          {{ row.original.type === 'time' ? 'Time' : 'Expense' }}
        </span>
      </template>
      <template #matterTitle-cell="{ row }">
        <NuxtLink :to="`/matters/${row.original.matterId}`" class="hover:underline" @click.stop>
          {{ row.original.matterTitle }}
        </NuxtLink>
      </template>
      <template #description-cell="{ row }">
        <div class="line-clamp-2 whitespace-normal min-w-48">
          {{ row.original.description || 'No description' }}
        </div>
        <div v-if="row.original.detail" class="text-xs text-muted">
          {{ row.original.detail }}
        </div>
      </template>
      <template #amountCents-cell="{ row }">
        <span v-if="row.original.type === 'time' && !row.original.billable" class="text-muted" />
        <span v-else-if="row.original.type === 'time' && !row.original.rateCents" class="text-muted">No rate</span>
        <span v-else>{{ formatCents(row.original.amountCents) }}</span>
      </template>
      <template #state-cell="{ row }">
        <UBadge :color="STATE_COLOR[row.original.state] ?? 'neutral'" :variant="row.original.state === 'Billed in Clio' ? 'outline' : 'subtle'" size="sm" :label="row.original.state" />
      </template>
      <template #empty>
        <div class="py-10 text-center text-muted">
          {{ filtered || range !== 'all' ? 'Nothing matches these filters.' : 'No time or expenses recorded here yet.' }}
        </div>
      </template>
    </DataTable>

    <UModal v-model:open="timeOpen" :title="editingTime === 'new' ? 'Add time' : 'Edit time'" description="Time is billed at the matter's hourly rate.">
      <template #body>
        <TimeEntryForm v-if="editingTime" :entry="editingTime === 'new' ? null : editingTime" :matter-id="matterId" @saved="savedTime" @cancel="editingTime = null" />
      </template>
    </UModal>
    <ExpenseModal v-model:open="vendorOpen" :bill-id="vendorExpense" :matter-id="matterId ?? pickedMatter" start="client" @done="vendorDone" />
    <UModal v-model:open="costOpen" :title="editingCost === 'new' ? 'Add expense' : 'Edit expense'" description="A cost paid or incurred for a matter.">
      <template #body>
        <ExpenseForm v-if="editingCost" :expense="editingCost === 'new' ? null : editingCost" :matter-id="matterId" @saved="savedCost" @cancel="editingCost = null" />
      </template>
    </UModal>
  </div>
</template>
