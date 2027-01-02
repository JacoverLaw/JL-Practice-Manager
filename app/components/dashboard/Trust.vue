<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

defineProps<{ data: WidgetData<'trust'> }>()
</script>

<template>
  <div class="flex flex-col gap-3">
    <DashboardFigure :value="dollars(data.totalCents)">
      held for {{ data.clientCount }} {{ data.clientCount === 1 ? 'client' : 'clients' }}
    </DashboardFigure>
    <ul v-if="data.clients.length" class="divide-y divide-default">
      <DashboardRow v-for="c in data.clients" :key="c.clientId" :to="`/contacts/${c.clientId}`" :label="c.clientName" :value="dollars(c.cents)" />
    </ul>
    <p class="text-xs text-muted">
      {{ data.lastReconciled ? `Last reconciled to the ${shortDay(data.lastReconciled)} statement` : 'Not reconciled in the app yet' }}
    </p>
  </div>
</template>
