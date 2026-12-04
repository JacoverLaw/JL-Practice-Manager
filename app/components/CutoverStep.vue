<script setup lang="ts">
/** One numbered step on the Switch off Clio page. `done` left out means there is nothing to tick. */
defineProps<{ n: number, title: string, done?: boolean }>()
</script>

<template>
  <div class="flex gap-4" :data-step="n" :data-done="done ? 'yes' : 'no'">
    <div
      class="flex size-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold"
      :class="done ? 'bg-success/15 text-success' : 'bg-elevated text-muted'"
    >
      <UIcon v-if="done" name="i-lucide-check" class="size-4" />
      <span v-else>{{ n }}</span>
    </div>
    <div class="min-w-0 flex-1 space-y-2 text-sm">
      <h2 class="text-base font-semibold">
        {{ title }}
      </h2>
      <slot />
      <div v-if="$slots.actions" class="flex flex-wrap items-center gap-2 pt-1">
        <slot name="actions" />
      </div>
    </div>
  </div>
</template>
