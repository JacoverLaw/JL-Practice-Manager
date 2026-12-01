<script setup lang="ts">
definePageMeta({ area: 'practice' })

type Range = 'week' | 'month' | 'last-month' | 'all'
const range = ref<Range>('week')

const iso = (d: Date) => d.toLocaleDateString('en-CA')
const bounds = computed<{ from?: string, to?: string }>(() => {
  const now = new Date()
  if (range.value === 'week') {
    // Weeks run Monday to Sunday.
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7))
    return { from: iso(start), to: iso(new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6)) }
  }
  if (range.value === 'month') return { from: iso(new Date(now.getFullYear(), now.getMonth(), 1)), to: iso(new Date(now.getFullYear(), now.getMonth() + 1, 0)) }
  if (range.value === 'last-month') return { from: iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: iso(new Date(now.getFullYear(), now.getMonth(), 0)) }
  return {}
})
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <UDashboardNavbar title="Time and expenses">
        <template #right>
          <UTabs
            v-model="range"
            :items="[{ label: 'This week', value: 'week' }, { label: 'This month', value: 'month' }, { label: 'Last month', value: 'last-month' }, { label: 'All', value: 'all' }]"
            :content="false"
            size="xs"
          />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <TimeExpensePanel :from="bounds.from" :to="bounds.to" />
    </template>
  </UDashboardPanel>
</template>
