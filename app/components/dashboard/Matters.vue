<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

defineProps<{ data: WidgetData<'matters'> }>()
</script>

<template>
  <ul v-if="data.rows.length" class="divide-y divide-default">
    <DashboardRow v-for="m in data.rows" :key="m.id" :to="`/matters/${m.id}`" :label="m.title" :detail="`${m.number} · ${m.clientName}`" />
  </ul>
  <p v-else class="text-sm text-muted">
    No open matters.
  </p>
</template>
