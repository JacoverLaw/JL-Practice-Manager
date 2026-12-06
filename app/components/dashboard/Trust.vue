<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

defineProps<{ data: WidgetData<'trust'> }>()
</script>

<template>
  <div class="flex flex-col gap-3 flex-1">
    <div class="flex items-baseline gap-2">
      <span class="text-2xl font-bold tabular-nums">{{ dollars(data.totalCents) }}</span>
      <span class="text-sm text-muted">held for {{ data.clientCount }} {{ data.clientCount === 1 ? 'client' : 'clients' }}</span>
    </div>
    <ul v-if="data.clients.length" class="divide-y divide-default text-sm">
      <li v-for="c in data.clients" :key="c.clientId" class="flex justify-between gap-3 py-1.5">
        <NuxtLink :to="`/contacts/${c.clientId}`" class="truncate hover:text-primary">{{ c.clientName }}</NuxtLink>
        <span class="tabular-nums">{{ dollars(c.cents) }}</span>
      </li>
    </ul>
    <div class="mt-auto rounded-md px-3 py-2 text-sm" :class="data.lastReconciled ? 'bg-success/10 text-success' : 'bg-elevated text-muted'">
      {{ data.lastReconciled ? `Last reconciled to the ${shortDay(data.lastReconciled)} statement` : 'Not reconciled in the app yet' }}
    </div>
  </div>
</template>
