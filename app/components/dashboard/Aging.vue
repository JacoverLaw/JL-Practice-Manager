<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

const props = defineProps<{ data: WidgetData<'aging'> }>()
/** Gray is not late yet; then one orange, stronger the later it is (darker on white, lighter on dark). */
const ROWS = [
  { key: 'current', label: 'Not yet due', color: 'bg-slate-400 dark:bg-slate-500' },
  { key: 'd1to30', label: '1 to 30 days late', color: 'bg-orange-400 dark:bg-orange-700' },
  { key: 'd31to60', label: '31 to 60 days late', color: 'bg-orange-600' },
  { key: 'd61to90', label: '61 to 90 days late', color: 'bg-orange-700 dark:bg-orange-400' },
  { key: 'over90', label: 'Over 90 days late', color: 'bg-orange-900 dark:bg-orange-200' }
] as const
const rows = computed(() => ROWS.map(r => ({ ...r, cents: props.data.buckets[r.key] })))
const owed = computed(() => rows.value.filter(r => r.cents > 0))
const summary = computed(() => owed.value.map(r => `${r.label} ${dollars(r.cents)}`).join(', '))
</script>

<template>
  <div class="flex flex-col gap-3">
    <DashboardFigure :value="dollars(data.owedCents)">
      from {{ data.clients }} {{ data.clients === 1 ? 'client' : 'clients' }}
    </DashboardFigure>
    <div v-if="owed.length" class="flex gap-0.5 h-2" role="img" :aria-label="`Owed by age: ${summary}`">
      <div v-for="r in owed" :key="r.key" class="min-w-1 first:rounded-s-full last:rounded-e-full" :class="r.color" :style="{ flex: `${r.cents} 1 0` }" :title="`${r.label}: ${dollars(r.cents)}`" />
    </div>
    <ul v-if="data.owedCents" class="space-y-2 text-sm">
      <li v-for="r in rows" :key="r.key" class="flex items-center justify-between gap-4">
        <span class="flex items-center gap-2"><span class="size-2 rounded-full" :class="r.color" />{{ r.label }}</span>
        <span class="tabular-nums" :class="r.cents ? 'text-highlighted' : 'text-muted'">{{ dollars(r.cents) }}</span>
      </li>
    </ul>
    <p v-else class="text-sm text-muted">
      No client owes you anything.
    </p>
  </div>
</template>
