<script setup lang="ts">
import { watchDebounced } from '@vueuse/core'
import { RATE_SOURCES, formatCents, type RateSource } from '#shared/practice'
import type { DataColumn } from '~/utils/table'

definePageMeta({ area: 'practice' })

interface Row {
  id: string
  number: string
  title: string
  clientId: string
  clientName: string
  status: string
  statusColor: string
  practiceArea: string | null
  billingMode: 'hourly' | 'flat_fee' | 'mixed'
  rateCents: number | null
  rateFrom: RateSource | null
  openedOn: string
  tags: { id: string, name: string, color: string }[]
}

const { data: options } = await useFetch('/api/practice/options')

const q = ref('')
const scope = ref<'open' | 'closed' | 'all'>('open')
const statusId = ref<string>('any')
const tagId = ref<string>('any')
const query = computed(() => ({
  q: q.value || undefined,
  scope: statusId.value === 'any' ? scope.value : 'all',
  statusId: statusId.value === 'any' ? undefined : statusId.value,
  tagId: tagId.value === 'any' ? undefined : tagId.value
}))
const { data, status, error, refresh } = await useFetch<{ rows: Row[] }>('/api/matters', { query, watch: false })
watchDebounced(query, () => refresh(), { debounce: 200 })

const statusItems = computed(() => [{ label: 'Any status', value: 'any' }, ...(options.value?.statuses ?? []).map(s => ({ label: s.name, value: s.id }))])
const tagItems = computed(() => [{ label: 'Any tag', value: 'any' }, ...(options.value?.tags ?? []).map(t => ({ label: t.name, value: t.id }))])

const BILLING = { hourly: 'Hourly', flat_fee: 'Flat fee', mixed: 'Mixed' }
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const columns: DataColumn<Row>[] = [
  { accessorKey: 'clientName', header: 'Client', wrap: true },
  { accessorKey: 'title', header: 'Matter', wrap: true },
  { id: 'number', accessorFn: r => Number(r.number) || 0, header: 'No.', hidden: true },
  { accessorKey: 'status', header: 'Status' },
  { id: 'practiceArea', accessorFn: r => r.practiceArea ?? '', header: 'Practice area', hidden: true },
  { id: 'tags', accessorFn: r => r.tags.map(t => t.name).join(', '), header: 'Tags', hidden: true },
  { accessorKey: 'billingMode', header: 'Billing', cell: ({ row }) => BILLING[row.original.billingMode] },
  { id: 'rate', accessorFn: r => r.rateCents ?? undefined, header: 'Hourly rate', hidden: true, cell: ({ row }) => row.original.rateCents == null ? '' : `${formatCents(row.original.rateCents)} (${RATE_SOURCES[row.original.rateFrom!]})` },
  { accessorKey: 'openedOn', header: 'Opened', cell: ({ row }) => date.format(new Date(row.original.openedOn)) }
]
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Matters">
        <template #right>
          <UButton icon="i-lucide-plus" label="New matter" to="/matters/new" />
        </template>
      </AppNavbar>
      <UDashboardToolbar class="justify-start max-sm:flex-wrap max-sm:py-2">
        <UInput v-model="q" icon="i-lucide-search" placeholder="Filter by client, matter or number" class="w-full sm:w-72" />
        <UTabs
          v-model="scope"
          :items="[{ label: 'Open', value: 'open' }, { label: 'Closed', value: 'closed' }, { label: 'All', value: 'all' }]"
          :content="false"
          size="xs"
          :class="{ 'opacity-50 pointer-events-none': statusId !== 'any' }"
        />
        <USelect v-model="statusId" :items="statusItems" class="flex-1 sm:flex-none sm:w-40" />
        <USelect v-model="tagId" :items="tagItems" class="flex-1 sm:flex-none sm:w-40" />
      </UDashboardToolbar>
    </template>

    <template #body>
      <DataTable
        name="matters"
        :data="data?.rows ?? []"
        :columns="columns"
        :loading="status === 'pending'"
        :failed="!!error"
        @retry="refresh()"
        :default-sort="{ id: 'clientName', desc: false }"
        @select="(_e, row) => navigateTo(`/matters/${row.original.id}`)"
      >
        <template #toolbar>
          <span v-if="!error" class="text-sm text-muted">{{ data?.rows.length ?? 0 }} {{ data?.rows.length === 1 ? 'matter' : 'matters' }}</span>
        </template>
        <template #number-cell="{ row }">
          <span class="font-mono text-sm text-muted">{{ row.original.number }}</span>
        </template>
        <template #title-cell="{ row }">
          <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span class="font-medium text-highlighted">{{ row.original.title }}</span>
            <UBadge v-for="t in row.original.tags" :key="t.id" :color="(t.color as any)" variant="subtle" size="sm" :label="t.name" />
          </div>
          <div v-if="row.original.practiceArea" class="text-xs text-muted">
            {{ row.original.practiceArea }}
          </div>
        </template>
        <template #status-cell="{ row }">
          <UBadge :color="(row.original.statusColor as any)" variant="subtle" :label="row.original.status" />
        </template>
        <template #empty>
          <div class="py-10 text-center text-muted">
            {{ q || statusId !== 'any' || tagId !== 'any' || scope !== 'open' ? 'No matters match these filters.' : 'No open matters. Open your first one with New matter.' }}
          </div>
        </template>
      </DataTable>
    </template>
  </UDashboardPanel>
</template>
