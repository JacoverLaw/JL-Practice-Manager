<script setup lang="ts">
import { watchDebounced } from '@vueuse/core'
import type { DataColumn } from '~/utils/table'

definePageMeta({ area: 'practice' })

interface Row {
  id: string
  type: 'person' | 'company'
  displayName: string
  email: string | null
  phone: string | null
  jobTitle: string | null
  matterCount: number
}

const q = ref('')
const type = ref<'all' | 'person' | 'company'>('all')
const archived = ref(false)
const query = computed(() => ({
  q: q.value || undefined,
  type: type.value === 'all' ? undefined : type.value,
  archived: String(archived.value)
}))
const { data, status, refresh } = await useFetch<{ rows: Row[] }>('/api/contacts', { query, watch: false })
watchDebounced(query, () => refresh(), { debounce: 200 })

const adding = ref(false)
const columns: DataColumn<Row>[] = [
  { accessorKey: 'displayName', header: 'Name' },
  { id: 'type', accessorFn: r => r.type === 'company' ? 'Company' : 'Person', header: 'Type', hidden: true },
  { id: 'jobTitle', accessorFn: r => r.jobTitle ?? '', header: 'Job title', hidden: true },
  { id: 'email', accessorFn: r => r.email ?? '', header: 'Email' },
  { id: 'phone', accessorFn: r => r.phone ?? '', header: 'Phone' },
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
      <UDashboardNavbar title="Contacts">
        <template #right>
          <UButton icon="i-lucide-plus" label="New contact" @click="adding = true" />
        </template>
      </UDashboardNavbar>
      <UDashboardToolbar>
        <UInput v-model="q" icon="i-lucide-search" placeholder="Filter by name, email or phone" class="w-72" />
        <USelect
          v-model="type"
          :items="[{ label: 'People and companies', value: 'all' }, { label: 'People', value: 'person' }, { label: 'Companies', value: 'company' }]"
          class="w-52"
        />
        <USwitch v-model="archived" label="Archived" />
        <span class="ml-auto text-sm text-muted">{{ data?.rows.length ?? 0 }} shown</span>
      </UDashboardToolbar>
    </template>

    <template #body>
      <DataTable
        name="contacts"
        :data="data?.rows ?? []"
        :columns="columns"
        :loading="status === 'pending'"
        @select="(_e, row) => navigateTo(`/contacts/${row.original.id}`)"
      >
        <template #displayName-cell="{ row }">
          <div class="flex items-center gap-2.5">
            <UIcon :name="row.original.type === 'company' ? 'i-lucide-building-2' : 'i-lucide-user'" class="size-4 text-muted shrink-0" />
            <span class="font-medium text-highlighted">{{ row.original.displayName }}</span>
            <span v-if="row.original.jobTitle" class="text-muted">{{ row.original.jobTitle }}</span>
          </div>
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
