<script setup lang="ts">
import { watchDebounced } from '@vueuse/core'
import type { DataColumn } from '~/utils/table'
import { CLIENT_STATUSES, type ClientStatus } from '#shared/intake'

definePageMeta({ area: 'practice' })

interface Row {
  id: string
  type: 'person' | 'company'
  displayName: string
  email: string | null
  phone: string | null
  jobTitle: string | null
  matterCount: number
  clientStatus: ClientStatus | null
}

const q = ref('')
const type = ref<'all' | 'person' | 'company'>('all')
const archived = ref(false)
const clientStatus = ref<ClientStatus | 'all'>('all')
const query = computed(() => ({
  status: clientStatus.value === 'all' ? undefined : clientStatus.value,
  q: q.value || undefined,
  type: type.value === 'all' ? undefined : type.value,
  archived: String(archived.value)
}))
const { data, status, error, refresh } = await useFetch<{ rows: Row[] }>('/api/contacts', { query, watch: false })
watchDebounced(query, () => refresh(), { debounce: 200 })

const adding = ref(false)
const columns: DataColumn<Row>[] = [
  { accessorKey: 'displayName', header: 'Name', wrap: true },
  { id: 'type', accessorFn: r => r.type === 'company' ? 'Company' : 'Person', header: 'Type', hidden: true },
  { id: 'jobTitle', accessorFn: r => r.jobTitle ?? '', header: 'Job title', hidden: true },
  { id: 'email', accessorFn: r => r.email ?? '', header: 'Email' },
  { id: 'phone', accessorFn: r => r.phone ?? '', header: 'Phone' },
  { id: 'clientStatus', accessorFn: r => r.clientStatus ? CLIENT_STATUSES[r.clientStatus].label : '', header: 'Status' },
  { accessorKey: 'matterCount', header: 'Matters as client', meta: { class: { th: 'text-right', td: 'text-right tabular-nums' } } }
]

async function onSaved(c: { id: string }) {
  adding.value = false
  await navigateTo(`/contacts/${c.id}`)
}
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Contacts">
        <template #right>
          <UButton icon="i-lucide-plus" label="New contact" @click="adding = true" />
        </template>
      </AppNavbar>
      <UDashboardToolbar class="justify-start max-sm:flex-wrap max-sm:py-2">
        <UInput v-model="q" icon="i-lucide-search" placeholder="Filter by name, email or phone" class="w-full sm:w-72" />
        <USelect
          v-model="type"
          :items="[{ label: 'People and companies', value: 'all' }, { label: 'People', value: 'person' }, { label: 'Companies', value: 'company' }]"
          class="flex-1 sm:flex-none sm:w-52"
        />
        <USelect
          v-model="clientStatus"
          :items="[{ label: 'Any status', value: 'all' }, ...Object.entries(CLIENT_STATUSES).map(([value, s]) => ({ label: s.label, value }))]"
          class="flex-1 sm:flex-none sm:w-48"
        />
        <USwitch v-model="archived" label="Archived" />
      </UDashboardToolbar>
    </template>

    <template #body>
      <DataTable
        name="contacts"
        :data="data?.rows ?? []"
        :columns="columns"
        :loading="status === 'pending'"
        :failed="!!error"
        @retry="refresh()"
        @select="(_e, row) => navigateTo(`/contacts/${row.original.id}`)"
      >
        <template #toolbar>
          <span v-if="!error" class="text-sm text-muted">{{ data?.rows.length ?? 0 }} {{ data?.rows.length === 1 ? 'contact' : 'contacts' }}</span>
        </template>
        <template #displayName-cell="{ row }">
          <div class="flex items-center gap-2.5 min-w-44">
            <UIcon :name="row.original.type === 'company' ? 'i-lucide-building-2' : 'i-lucide-user'" class="size-4 text-muted shrink-0" />
            <span class="font-medium text-highlighted">{{ row.original.displayName }}</span>
            <span v-if="row.original.jobTitle" class="text-muted">{{ row.original.jobTitle }}</span>
          </div>
        </template>
        <template #clientStatus-cell="{ row }">
          <UBadge v-if="row.original.clientStatus" :color="CLIENT_STATUSES[row.original.clientStatus].color" variant="subtle" :label="CLIENT_STATUSES[row.original.clientStatus].label" />
        </template>
        <template #empty>
          <div class="py-10 text-center text-muted">
            {{ q || type !== 'all' || archived ? 'No contacts match these filters.' : 'No contacts yet. Add your first one to get started.' }}
          </div>
        </template>
      </DataTable>

      <UModal v-model:open="adding" title="New contact" description="Add a person or a company.">
        <template #body>
          <ContactForm @saved="onSaved" @cancel="adding = false" />
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
