<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

const props = defineProps<{ data: WidgetData<'hours'> }>()
const max = computed(() => Math.max(480, ...props.data.days.map(d => d.minutes)))
const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short' })
</script>

<template>
  <div class="flex flex-col gap-3">
    <div class="flex items-baseline gap-2">
      <span class="text-2xl font-bold tabular-nums">{{ hoursOf(data.minutes) }}</span>
      <span class="text-sm text-muted">billable hours{{ data.cents ? `, ${dollars(data.cents)}` : '' }}</span>
    </div>
    <div class="flex items-end gap-2 h-24 border-b border-default" role="img" :aria-label="data.days.map(d => `${day(d.day)} ${hoursOf(d.minutes)} hours`).join(', ')">
      <div v-for="d in data.days" :key="d.day" class="flex-1 h-full flex items-end" :title="`${day(d.day)}: ${hoursOf(d.minutes)} h`">
        <div class="w-full rounded-t-sm bg-orange-500" :style="{ height: `${d.minutes ? Math.max(2, d.minutes / max * 100) : 0}%` }" />
      </div>
    </div>
    <div class="flex gap-2 -mt-2">
      <div v-for="d in data.days" :key="d.day" class="flex-1 text-center text-xs text-muted">{{ day(d.day) }}</div>
    </div>
  </div>
</template>
