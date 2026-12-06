<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

const props = defineProps<{ data: WidgetData<'aging'> }>()
const ROWS = [
  { key: 'current', label: 'Not yet due', color: 'bg-orange-300' },
  { key: 'd1to30', label: '1 to 30 days late', color: 'bg-orange-500' },
  { key: 'd31to60', label: '31 to 60 days', color: 'bg-orange-700' },
  { key: 'd61to90', label: '61 to 90 days', color: 'bg-orange-800' },
  { key: 'over90', label: 'Over 90 days', color: 'bg-orange-950' }
] as const
const rows = computed(() => ROWS.map(r => ({ ...r, cents: props.data.buckets[r.key], pct: props.data.owedCents ? props.data.buckets[r.key] / props.data.owedCents * 100 : 0 })))
const summary = computed(() => rows.value.filter(r => r.cents).map(r => `${r.label} ${dollars(r.cents)}`).join(', '))
</script>

<template>
  <div class="flex flex-col gap-3">
    <div class="flex items-baseline gap-2">
      <span class="text-2xl font-bold tabular-nums">{{ dollars(data.owedCents) }}</span>
      <span class="text-sm text-muted">from {{ data.clients }} {{ data.clients === 1 ? 'client' : 'clients' }}</span>
    </div>
    <div v-if="data.owedCents" class="flex h-3 rounded overflow-hidden bg-elevated" role="img" :aria-label="`Owed by age: ${summary}`">
      <div v-for="r in rows" :key="r.key" :class="r.color" :style="{ width: `${r.pct}%` }" />
    </div>
    <ul class="divide-y divide-default text-sm">
      <li v-for="r in rows" :key="r.key" class="flex items-center justify-between py-1.5">
        <span class="flex items-center gap-2"><span class="size-2.5 rounded-sm" :class="r.color" />{{ r.label }}</span>
        <span class="tabular-nums" :class="r.cents ? '' : 'text-muted'">{{ dollars(r.cents) }}</span>
      </li>
    </ul>
  </div>
</template>
