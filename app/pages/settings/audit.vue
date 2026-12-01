<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'

definePageMeta({ area: 'settings' })

interface Row {
  id: number
  at: string
  actor: string
  action: string
  entity: string
  entityId: string | null
  ip: string | null
}

const rows = ref<Row[]>([])
const nextBefore = ref<number | null>(null)
const loading = ref(false)

async function load(more = false) {
  loading.value = true
  try {
    const res = await $fetch<{ rows: Row[], nextBefore: number | null }>('/api/audit', {
      query: more && nextBefore.value ? { before: nextBefore.value } : {}
    })
    rows.value = more ? [...rows.value, ...res.rows] : res.rows
    nextBefore.value = res.nextBefore
  }
  finally {
    loading.value = false
  }
}
await load()

const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
const columns: TableColumn<Row>[] = [
  { accessorKey: 'at', header: 'When', cell: ({ row }) => fmt.format(new Date(row.original.at)) },
  { accessorKey: 'actor', header: 'Who' },
  { accessorKey: 'action', header: 'Action' },
  { accessorKey: 'entity', header: 'Record', cell: ({ row }) => row.original.entityId ? `${row.original.entity} ${row.original.entityId.slice(0, 8)}` : row.original.entity },
  { accessorKey: 'ip', header: 'IP address' }
]
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <UDashboardNavbar title="Audit log" />
    </template>
    <template #body>
      <p class="text-muted">
        A permanent record of every sign-in and change. Entries cannot be edited or deleted.
      </p>
      <UTable :data="rows" :columns="columns" :loading="loading" class="border border-default rounded-lg" />
      <div v-if="nextBefore">
        <UButton color="neutral" variant="outline" label="Load older entries" :loading="loading" @click="load(true)" />
      </div>
    </template>
  </UDashboardPanel>
</template>
