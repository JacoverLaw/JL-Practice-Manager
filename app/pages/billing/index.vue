<script setup lang="ts">
import type { DataColumn } from '~/utils/table'
import { formatCents } from '#shared/practice'
import { formatHours } from '#shared/time'
import { invoiceState } from '#shared/billing'

definePageMeta({ area: 'billing' })

const toast = useToast()
const route = useRoute()
const tab = ref<'ready' | 'invoices' | 'reminders'>(route.query.tab === 'reminders' ? 'reminders' : route.query.tab === 'invoices' ? 'invoices' : 'ready')
const filter = ref<'all' | 'draft' | 'open' | 'paid' | 'void'>('all')

const { data: ready, error: readyError, refresh: refreshReady } = await useFetch('/api/billing/unbilled')
const { data: list, error: listError, status: listStatus, refresh: refreshList } = await useFetch('/api/invoices', { query: computed(() => ({ status: filter.value })) })

// The server adds up only the invoices it lists, so what is owed is read from the lists that hold every unpaid one.
const outstanding = ref(0)
watch(list, () => {
  if (filter.value === 'all' || filter.value === 'open') outstanding.value = list.value?.totals.outstandingCents ?? 0
}, { immediate: true })

const starting = ref<string | null>(null)
async function start(matterId: string) {
  starting.value = matterId
  try {
    const inv = await $fetch('/api/invoices', { method: 'POST', body: { matterId } })
    await navigateTo(`/billing/${inv.id}`)
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not start the invoice', color: 'error' })
    await Promise.all([refreshReady(), refreshList()])
  }
  finally {
    starting.value = null
  }
}

// Choosing invoices to email together
const picked = ref<string[]>([])
watch(filter, () => picked.value = [])
type Row = NonNullable<typeof list.value>['rows'][number]
const canEmail = (r: Row) => r.status === 'issued' || r.status === 'paid'
const emailable = computed(() => (list.value?.rows ?? []).filter(canEmail))
const pickedRows = computed(() => emailable.value.filter(r => picked.value.includes(r.id)))
const toggle = (id: string, on: boolean) => picked.value = on ? [...picked.value, id] : picked.value.filter(p => p !== id)
const pickOnly = (rows: Row[]) => picked.value = rows.map(r => r.id)
const unsent = computed(() => emailable.value.filter(r => r.status === 'issued' && !r.sentAt))
const overdue = computed(() => emailable.value.filter(r => r.status === 'issued' && r.dueOn && r.dueOn < now))
const allPicked = computed(() => emailable.value.length > 0 && picked.value.length === emailable.value.length)

const bulkOpen = ref(false)
const bulkKind = ref<'invoice' | 'reminder'>('invoice')
function openBulk(kind: 'invoice' | 'reminder') {
  bulkKind.value = kind
  bulkOpen.value = true
}
// One LEDES file holding all the ticked invoices, for a client's billing portal
const exporting = ref(false)
async function exportLedes() {
  exporting.value = true
  try {
    const file = await downloadLedes(pickedRows.value.map(r => r.id))
    toast.add({ title: `Downloaded ${file.filename}`, description: file.warnings.length ? `Check before uploading: ${file.warnings.slice(0, 3).join(' ')}` : undefined, color: file.warnings.length ? 'warning' : 'success', duration: file.warnings.length ? 15000 : undefined })
  }
  catch (e: any) {
    toast.add({ title: 'No file was made', description: e?.data?.statusMessage || 'Could not make the LEDES file', color: 'error', duration: 15000 })
  }
  finally {
    exporting.value = false
  }
}
async function bulkDone() {
  await refreshList()
  picked.value = []
}
const ago = (at: string | null) => at ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(at)) : ''

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string | null) => d ? day.format(new Date(`${d}T00:00:00Z`)) : ''
const now = today()

const right = { class: { th: 'text-right', td: 'text-right tabular-nums' } }
type Ready = NonNullable<typeof ready.value>['rows'][number]
const readyColumns: DataColumn<Ready>[] = [
  { accessorKey: 'clientName', header: 'Client', wrap: true },
  { accessorKey: 'title', header: 'Matter', wrap: true },
  { accessorKey: 'minutes', header: 'Hours', meta: right, cell: ({ row }) => row.original.minutes ? formatHours(row.original.minutes) : '' },
  { id: 'fees', accessorFn: r => r.timeCents + r.flatFeeCents, header: 'Fees', meta: right },
  { accessorKey: 'expenseCents', header: 'Expenses', meta: right, cell: ({ row }) => row.original.expenseCents ? formatCents(row.original.expenseCents) : '' },
  { accessorKey: 'totalCents', header: 'Total', meta: { class: { th: 'text-right', td: 'text-right tabular-nums font-medium text-highlighted' } }, cell: ({ row }) => formatCents(row.original.totalCents) },
  { id: 'oldest', accessorFn: r => r.oldest ?? '', header: 'Oldest', cell: ({ row }) => date(row.original.oldest) },
  { id: 'action', header: '', label: 'Action', sortable: false, fixed: true, meta: { class: { th: 'w-0', td: 'text-right' } } }
]
const invoiceColumns: DataColumn<Row>[] = [
  { id: 'pick', header: '', label: 'Select', sortable: false, fixed: true, meta: { class: { th: 'w-8', td: 'w-8' } } },
  { id: 'number', accessorFn: r => r.number ?? '', header: 'Invoice' },
  { accessorKey: 'clientName', header: 'Client', wrap: true },
  { accessorKey: 'matterTitle', header: 'Matter', wrap: true },
  { id: 'issuedOn', accessorFn: r => r.issuedOn ?? '', header: 'Date', cell: ({ row }) => date(row.original.issuedOn) },
  { id: 'dueOn', accessorFn: r => r.dueOn ?? '', header: 'Due', cell: ({ row }) => date(row.original.dueOn) },
  { accessorKey: 'totalCents', header: 'Total', meta: right, cell: ({ row }) => formatCents(row.original.totalCents) },
  { id: 'paid', accessorFn: r => r.paidCents, header: 'Paid', meta: right, hidden: true, cell: ({ row }) => row.original.paidCents ? formatCents(row.original.paidCents) : '' },
  { id: 'balance', accessorFn: r => r.status === 'issued' ? r.totalCents - r.paidCents : 0, header: 'Balance', meta: right, cell: ({ row }) => row.original.status === 'issued' ? formatCents(row.original.totalCents - row.original.paidCents) : '' },
  { id: 'state', accessorFn: r => invoiceState(r, now).label, header: 'Status' },
  { id: 'clientEmail', accessorFn: r => r.clientEmail ?? '', header: 'Client email', hidden: true },
  { id: 'sentAt', accessorFn: r => r.sentAt ?? '', header: 'Emailed', hidden: true, cell: ({ row }) => ago(row.original.sentAt) },
  { id: 'remindedAt', accessorFn: r => r.remindedAt ?? '', header: 'Last reminder', hidden: true, cell: ({ row }) => ago(row.original.remindedAt) }
]
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Invoices and Billing">
        <template #tabs>
          <UTabs
            v-model="tab"
            :items="[{ label: `Ready to bill (${ready?.rows.length ?? 0})`, value: 'ready' }, { label: 'Invoices', value: 'invoices' }, { label: 'Reminders', value: 'reminders' }]"
            :content="false"
            variant="link"
            size="md"
            class="w-max -mx-3"
            :ui="SECTION_TABS"
          />
        </template>
      </AppNavbar>
    </template>

    <template #body>
      <template v-if="tab === 'ready'">
        <DataTable v-if="readyError || ready?.rows.length" name="billing-ready" :data="ready?.rows ?? []" :columns="readyColumns" :default-sort="{ id: 'clientName', desc: false }" :failed="!!readyError" @retry="refreshReady()">
          <template #toolbar>
            <DashboardFigure v-if="!readyError" :value="formatCents(ready?.totalCents ?? 0)">
              unbilled across {{ ready?.rows.length ?? 0 }} {{ ready?.rows.length === 1 ? 'matter' : 'matters' }}
            </DashboardFigure>
          </template>
          <template #title-cell="{ row }">
            <NuxtLink :to="`/matters/${row.original.matterId}`" class="font-medium text-highlighted hover:underline">{{ row.original.title }}</NuxtLink>
          </template>
          <template #fees-cell="{ row }">
            {{ row.original.timeCents + row.original.flatFeeCents ? formatCents(row.original.timeCents + row.original.flatFeeCents) : '' }}
            <div v-if="row.original.flatFeeCents" class="text-xs text-muted">
              flat fee
            </div>
          </template>
          <template #action-cell="{ row }">
            <UButton v-if="row.original.draftId" color="neutral" variant="outline" size="xs" label="Open draft" :to="`/billing/${row.original.draftId}`" />
            <UButton v-else color="neutral" variant="outline" size="xs" label="Start invoice" :loading="starting === row.original.matterId" @click="start(row.original.matterId)" />
          </template>
        </DataTable>
        <div v-else class="flex flex-col items-center text-center gap-2 py-20">
          <UIcon name="i-lucide-circle-check" class="size-6 text-success" />
          <p class="font-medium">
            Nothing is waiting to be billed.
          </p>
          <p class="text-muted text-sm max-w-sm">
            Billable time and expenses appear here as you record them. Work already billed in Clio is left out.
          </p>
        </div>
      </template>

      <RemindersPanel v-else-if="tab === 'reminders'" @sent="refreshList()" />

      <template v-else>
        <DashboardFigure v-if="!listError" :value="formatCents(outstanding)">
          outstanding
        </DashboardFigure>
        <DataTable
          name="billing-invoices"
          :data="list?.rows ?? []"
          :columns="invoiceColumns"
          :loading="listStatus === 'pending'"
          :failed="!!listError"
          @retry="refreshList()"
          @select="(_e, row) => navigateTo(`/billing/${row.original.id}`)"
        >
          <template #toolbar>
            <template v-if="picked.length">
              <span class="text-sm font-medium">{{ picked.length }} selected</span>
              <UButton size="xs" icon="i-lucide-send" label="Email invoices" @click="openBulk('invoice')" />
              <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-bell" label="Send reminders" @click="openBulk('reminder')" />
              <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-file-code" label="LEDES file" :loading="exporting" @click="exportLedes" />
              <UButton size="xs" color="neutral" variant="ghost" label="Clear" @click="picked = []" />
            </template>
            <template v-else>
              <UTabs
                v-model="filter"
                :items="[{ label: 'All', value: 'all' }, { label: 'Drafts', value: 'draft' }, { label: 'Unpaid', value: 'open' }, { label: 'Paid', value: 'paid' }, { label: 'Void', value: 'void' }]"
                :content="false"
                size="xs"
              />
              <span v-if="emailable.length" class="flex flex-wrap items-center gap-2 sm:ml-2">
                <span class="text-sm text-muted">Tick invoices to email or export together{{ unsent.length || overdue.length ? ', or select:' : '' }}</span>
                <UButton v-if="unsent.length" size="xs" color="neutral" variant="outline" :label="`Not yet emailed (${unsent.length})`" @click="pickOnly(unsent)" />
                <UButton v-if="overdue.length" size="xs" color="neutral" variant="outline" :label="`Overdue (${overdue.length})`" @click="pickOnly(overdue)" />
              </span>
            </template>
          </template>
          <template #empty>
            <p class="py-10 text-center text-muted">
              No invoices here yet.
            </p>
          </template>
          <template #pick-header>
            <UCheckbox v-if="emailable.length" :model-value="allPicked" aria-label="Select all" @update:model-value="v => pickOnly(v ? emailable : [])" />
          </template>
          <template #pick-cell="{ row }">
            <span @click.stop>
              <UCheckbox v-if="canEmail(row.original)" :model-value="picked.includes(row.original.id)" :aria-label="`Select invoice ${row.original.number}`" @update:model-value="v => toggle(row.original.id, v === true)" />
            </span>
          </template>
          <template #number-cell="{ row }">
            <NuxtLink :to="`/billing/${row.original.id}`" class="tabular-nums hover:underline">{{ row.original.number ?? 'Draft' }}</NuxtLink>
          </template>
          <template #clientName-cell="{ row }">
            <span class="font-medium text-highlighted">{{ row.original.clientName }}</span>
          </template>
          <template #state-cell="{ row }">
            <UBadge :color="invoiceState(row.original, now).color" variant="subtle" :label="invoiceState(row.original, now).label" />
            <div v-if="canEmail(row.original) && (row.original.sentAt || row.original.remindedAt)" class="text-xs text-muted mt-0.5 whitespace-nowrap">
              <span v-if="row.original.sentAt">Emailed {{ ago(row.original.sentAt) }}</span><span v-if="row.original.remindedAt">{{ row.original.sentAt ? ', ' : '' }}{{ row.original.reminders > 1 ? `${row.original.reminders} reminders, last` : 'reminded' }} {{ ago(row.original.remindedAt) }}</span>
            </div>
          </template>
        </DataTable>
        <BulkEmailModal v-model:open="bulkOpen" :invoice-ids="pickedRows.map(r => r.id)" :kind="bulkKind" @done="bulkDone" />
      </template>
    </template>
  </UDashboardPanel>
</template>
