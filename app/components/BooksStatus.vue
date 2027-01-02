<script setup lang="ts">
/** Whether the books are closed through a date, which opens the window to change it, and whether they balance. */
defineProps<{ closed?: string | null, inBalance: boolean }>()
const emit = defineEmits<{ lock: [] }>()
</script>

<template>
  <div class="flex items-center gap-2 text-sm text-muted">
    <UButton color="neutral" variant="ghost" size="sm" :icon="closed ? 'i-lucide-lock' : 'i-lucide-lock-open'" :label="closed ? `Closed through ${closed}` : 'No closed period'" @click="emit('lock')" />
    <span class="flex items-center gap-1.5 whitespace-nowrap" :class="inBalance ? '' : 'font-medium text-error'">
      <UIcon :name="inBalance ? 'i-lucide-circle-check' : 'i-lucide-triangle-alert'" class="size-4" :class="inBalance ? 'text-success' : ''" />
      {{ inBalance ? 'Books in balance' : 'Books out of balance' }}
    </span>
  </div>
</template>
