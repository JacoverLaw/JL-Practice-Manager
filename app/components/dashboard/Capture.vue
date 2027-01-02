<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

defineProps<{ data: WidgetData<'capture'> }>()
</script>

<template>
  <div class="flex flex-col gap-3">
    <template v-if="!data.connected">
      <p class="text-sm text-muted">
        Connect Google to turn sent mail and calendar events into draft time.
      </p>
      <UButton size="sm" color="neutral" variant="outline" label="Connect Google" to="/settings/integrations" class="self-start" />
    </template>
    <template v-else>
      <DashboardFigure :value="data.count">
        {{ data.count === 1 ? 'draft' : 'drafts' }} from the last 30 days{{ data.minutes ? `, ${hoursOf(data.minutes)} hours` : '' }}
      </DashboardFigure>
      <ul v-if="data.recent.length" class="divide-y divide-default">
        <DashboardRow v-for="d in data.recent" :key="d.key" :label="d.description || 'No description'" :detail="shortDay(d.workedOn)" :value="`${hoursOf(d.minutes)} h`" />
      </ul>
      <p v-else class="text-sm text-muted">
        Nothing waiting. Read your mail and calendar from the capture page.
      </p>
    </template>
  </div>
</template>
