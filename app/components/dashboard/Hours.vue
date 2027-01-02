<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

const props = defineProps<{ data: WidgetData<'hours'>, today: string }>()
/** A full-height bar is an eight-hour day, or the longest day if that is more. */
const max = computed(() => Math.max(480, ...props.data.days.map(d => d.minutes)))
const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short' })
</script>

<template>
  <div class="flex flex-col gap-3">
    <DashboardFigure :value="hoursOf(data.minutes)">
      billable hours{{ data.cents ? `, ${dollars(data.cents)}` : '' }}
    </DashboardFigure>
    <div role="img" :aria-label="data.days.map(d => `${day(d.day)} ${hoursOf(d.minutes)} hours`).join(', ')">
      <div class="flex gap-2 h-28 border-b border-accented">
        <div v-for="d in data.days" :key="d.day" class="flex-1 min-w-0 flex flex-col items-center justify-end">
          <span v-if="d.minutes" class="text-xs tabular-nums mb-1">{{ hoursOf(d.minutes) }}</span>
          <!-- The label above the bar takes 1.25rem, so bars scale to what is left. -->
          <div v-if="d.minutes" class="w-full max-w-6 rounded-t-sm bg-orange-500" :style="{ height: `calc((100% - 1.25rem) * ${Math.max(0.02, d.minutes / max)})` }" />
        </div>
      </div>
      <div class="flex gap-2 mt-1">
        <div v-for="d in data.days" :key="d.day" class="flex-1 text-center text-xs" :class="d.day === today ? 'font-semibold text-highlighted' : 'text-muted'">
          {{ day(d.day) }}
        </div>
      </div>
    </div>
  </div>
</template>
