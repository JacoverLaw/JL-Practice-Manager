<script setup lang="ts">
/** The one number a dashboard card leads with, and the words that say what it counts. */
defineProps<{ value: string | number }>()
</script>

<template>
  <div class="flex flex-wrap items-baseline gap-x-2">
    <span class="text-2xl font-semibold text-highlighted">{{ value }}</span>
    <span class="text-sm text-muted"><slot /></span>
  </div>
</template>
