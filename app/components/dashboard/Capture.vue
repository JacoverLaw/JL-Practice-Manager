<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

defineProps<{ data: WidgetData<'capture'>, from: string, to: string }>()
</script>

<template>
  <div class="flex flex-col gap-3 flex-1">
    <template v-if="!data.connected">
      <p class="text-sm text-muted">Connect Google to turn sent mail and calendar events into draft time.</p>
      <UButton size="sm" color="neutral" variant="outline" label="Connect Google" to="/settings/integrations" class="self-start" />
    </template>
    <template v-else>
      <div class="flex items-baseline gap-2">
        <span class="text-2xl font-bold tabular-nums">{{ data.count }}</span>
        <span class="text-sm text-muted">{{ data.count === 1 ? 'draft' : 'drafts' }} from the last 30 days{{ data.minutes ? `, ${hoursOf(data.minutes)} hours` : '' }}</span>
      </div>
      <ul v-if="data.recent.length" class="divide-y divide-default text-sm">
        <li v-for="d in data.recent" :key="d.key" class="flex justify-between gap-3 py-1.5">
          <span class="truncate">{{ d.description || 'No description' }}</span>
          <span class="text-muted tabular-nums whitespace-nowrap">{{ shortDay(d.workedOn) }} · {{ hoursOf(d.minutes) }} h</span>
        </li>
      </ul>
      <p v-else class="text-sm text-muted">Nothing waiting. Read your mail and calendar from the capture page.</p>
      <UButton size="sm" class="self-start mt-auto" :color="data.count ? 'primary' : 'neutral'" :variant="data.count ? 'solid' : 'outline'" :label="data.count ? 'Review drafts' : 'Open capture'" :to="`/time/capture?from=${from}&to=${to}`" />
    </template>
  </div>
</template>
