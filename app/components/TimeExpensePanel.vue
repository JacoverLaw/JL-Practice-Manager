<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'
import { formatHours } from '#shared/time'
import { formatCents } from '#shared/practice'
import type { TimeEntryRow } from '~/components/TimeEntryForm.vue'
import type { ExpenseRow } from '~/components/ExpenseForm.vue'

/**
 * Time entries and expenses with totals, add and edit. With `matterId` it
 * shows that matter only; otherwise everything in the chosen date range.
 */
const props = defineProps<{ matterId?: string, from?: string, to?: string }>()

interface TimeRow extends TimeEntryRow { matterNumber: string, matterTitle: string, clientName: string, valueCents: number, billedInClio?: boolean, invoiceId?: string | null }
interface CostRow extends ExpenseRow { matterNumber: string, matterTitle: string, clientName: string, vendorName: string | null, billedInClio?: boolean, invoiceId?: string | null }

const tab = ref<'time' | 'expenses'>('time')
const query = computed(() => ({ matterId: props.matterId, from: props.from, to: props.to }))
const { data: time, refresh: refreshTime, status: timeStatus } = await useFetch<{ rows: TimeRow[], totals: { minutes: number, billableMinutes: number, valueCents: number } }>('/api/time-entries', { query })
const { data: costs, refresh: refreshCosts, status: costStatus } = await useFetch<{ rows: CostRow[], totals: { amountCents: number, billableCents: number } }>('/api/expenses', { query })

// Bumped when a timer is logged elsewhere on the screen.
const timeChanged = useState('time-changed', () => 0)
watch(timeChanged, () => refreshTime())

const { create: createTimer } = useTimers()
const toast = useToast()
async function startTimer() {
  await createTimer({ matterId: props.matterId })
  toast.add({ title: 'Timer started', color: 'success' })
}

const editingTime = ref<TimeRow | null | 'new'>(null)
const editingCost = ref<CostRow | null | 'new'>(null)
const timeOpen = computed({ get: () => !!editingTime.value, set: (v) => { if (!v) editingTime.value = null } })
const costOpen = computed({ get: () => !!editingCost.value, set: (v) => { if (!v) editingCost.value = null } })
async function savedTime() {
  editingTime.value = null
  await refreshTime()
}
async function savedCost() {
  editingCost.value = null
  await refreshCosts()
}

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const right = { class: { th: 'text-right', td: 'text-right tabular-nums' } }
const matterCol = <T extends { matterNumber: string }>(): TableColumn<T>[] => props.matterId ? [] : [{ accessorKey: 'matterNumber', header: 'Matter' }]

const timeColumns = computed<TableColumn<TimeRow>[]>(() => [
  { accessorKey: 'workedOn', header: 'Date', cell: ({ row }) => date.format(new Date(row.original.workedOn)) },
  ...matterCol<TimeRow>(),
  { accessorKey: 'description', header: 'Description' },
  { accessorKey: 'minutes', header: 'Hours', meta: right, cell: ({ row }) => formatHours(row.original.minutes) },
  { accessorKey: 'valueCents', header: 'Amount', meta: right }
])
const costColumns = computed<TableColumn<CostRow>[]>(() => [
  { accessorKey: 'incurredOn', header: 'Date', cell: ({ row }) => date.format(new Date(row.original.incurredOn)) },
  ...matterCol<CostRow>(),
  { accessorKey: 'description', header: 'Description' },
  { accessorKey: 'kind', header: 'Type', cell: ({ row }) => row.original.kind === 'hard' ? 'Hard cost' : 'Soft cost' },
  { accessorKey: 'amountCents', header: 'Amount', meta: right }
])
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
        v-model="tab"
        :items="[{ label: `Time (${time?.rows.length ?? 0})`, value: 'time' }, { label: `Expenses (${costs?.rows.length ?? 0})`, value: 'expenses' }]"
        :content="false"
        size="sm"
      />
      <span class="flex-1" />
      <UButton color="neutral" variant="outline" icon="i-lucide-timer" label="Start timer" @click="startTimer" />
      <UButton color="neutral" variant="outline" icon="i-lucide-receipt" label="Add expense" @click="editingCost = 'new'" />
      <UButton icon="i-lucide-plus" label="Add time" @click="editingTime = 'new'" />
    </div>

    <UTable
      v-if="tab === 'time'"
      :data="time?.rows ?? []"
      :columns="timeColumns"
      :loading="timeStatus === 'pending'"
      class="border border-default rounded-lg"
      :ui="{ tr: 'cursor-pointer' }"
      @select="(_e, row) => editingTime = row.original"
    >
      <template #matterNumber-cell="{ row }">
        <NuxtLink :to="`/matters/${row.original.matterId}`" class="hover:underline" @click.stop>
          <span class="font-mono text-sm">{{ row.original.matterNumber }}</span>
          <span class="text-muted"> · {{ row.original.clientName }}</span>
        </NuxtLink>
      </template>
      <template #description-cell="{ row }">
        <span class="line-clamp-2 whitespace-normal">{{ row.original.description || 'No description' }}</span>
      </template>
      <template #valueCents-cell="{ row }">
        <UBadge v-if="!row.original.billable" color="neutral" variant="subtle" size="sm" label="Not billable" />
        <UBadge v-if="row.original.billedInClio" color="neutral" variant="outline" size="sm" label="Billed in Clio" />
        <UBadge v-if="row.original.invoiceId" color="primary" variant="subtle" size="sm" label="On invoice" />
        <span v-else-if="row.original.rateCents">{{ formatCents(row.original.valueCents) }}</span>
        <span v-else class="text-muted">No rate</span>
      </template>
      <template #empty>
        <div class="py-10 text-center text-muted">
          No time recorded here yet.
        </div>
      </template>
    </UTable>

    <UTable
      v-else
      :data="costs?.rows ?? []"
      :columns="costColumns"
      :loading="costStatus === 'pending'"
      class="border border-default rounded-lg"
      :ui="{ tr: 'cursor-pointer' }"
      @select="(_e, row) => editingCost = row.original"
    >
      <template #matterNumber-cell="{ row }">
        <NuxtLink :to="`/matters/${row.original.matterId}`" class="hover:underline" @click.stop>
          <span class="font-mono text-sm">{{ row.original.matterNumber }}</span>
          <span class="text-muted"> · {{ row.original.clientName }}</span>
        </NuxtLink>
      </template>
      <template #description-cell="{ row }">
        <div class="whitespace-normal">
          {{ row.original.description || row.original.category || 'No description' }}
        </div>
        <div v-if="row.original.vendorName || (row.original.description && row.original.category)" class="text-xs text-muted">
          {{ [row.original.description ? row.original.category : null, row.original.vendorName].filter(Boolean).join(' · ') }}
        </div>
      </template>
      <template #amountCents-cell="{ row }">
        <UBadge v-if="!row.original.billable" color="neutral" variant="subtle" size="sm" label="Not billable" class="mr-2" />
        <UBadge v-if="row.original.billedInClio" color="neutral" variant="outline" size="sm" label="Billed in Clio" class="mr-2" />
        <UBadge v-if="row.original.invoiceId" color="primary" variant="subtle" size="sm" label="On invoice" class="mr-2" />
        {{ formatCents(row.original.amountCents) }}
      </template>
      <template #empty>
        <div class="py-10 text-center text-muted">
          No expenses recorded here yet.
        </div>
      </template>
    </UTable>

    <UModal v-model:open="timeOpen" :title="editingTime === 'new' ? 'Add time' : 'Edit time'" description="Time is billed at the matter's hourly rate.">
      <template #body>
        <TimeEntryForm v-if="editingTime" :entry="editingTime === 'new' ? null : editingTime" :matter-id="matterId" @saved="savedTime" @cancel="editingTime = null" />
      </template>
    </UModal>
    <UModal v-model:open="costOpen" :title="editingCost === 'new' ? 'Add expense' : 'Edit expense'" description="A cost paid or incurred for a matter.">
      <template #body>
        <ExpenseForm v-if="editingCost" :expense="editingCost === 'new' ? null : editingCost" :matter-id="matterId" @saved="savedCost" @cancel="editingCost = null" />
      </template>
    </UModal>
  </div>
</template>
