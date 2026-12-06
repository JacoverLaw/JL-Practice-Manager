<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

defineProps<{ data: WidgetData<'matters'> }>()
</script>

<template>
  <ul class="divide-y divide-default text-sm">
    <li v-for="m in data.rows" :key="m.id" class="py-1.5">
      <NuxtLink :to="`/matters/${m.id}`" class="hover:text-primary block truncate">{{ m.title }}</NuxtLink>
      <div class="text-xs text-muted truncate">{{ m.number }} · {{ m.clientName }}</div>
    </li>
    <li v-if="!data.rows.length" class="text-muted py-1.5">No open matters.</li>
  </ul>
</template>
