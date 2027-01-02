<script setup lang="ts">
/**
 * A few related figures in one card, the first leading. Used where a page opens
 * with its totals; a figure on its own uses DashboardFigure.
 */
defineProps<{ items: { label: string, value: string, detail?: string, late?: boolean }[] }>()
</script>

<template>
  <dl class="grid grid-cols-2 gap-x-6 gap-y-4 rounded-lg border border-default bg-default p-4 md:flex md:gap-0">
    <div v-for="(f, n) in items" :key="f.label" class="min-w-0 md:flex-1" :class="n ? 'md:border-l md:border-default md:pl-6' : 'md:pr-6'">
      <dt class="text-sm text-muted">
        {{ f.label }}
      </dt>
      <dd class="flex h-8 items-center font-semibold" :class="[n ? 'text-lg' : 'text-2xl', f.late ? 'text-error' : 'text-highlighted']">
        {{ f.value }}
      </dd>
      <dd v-if="f.detail" class="text-sm text-muted">
        {{ f.detail }}
      </dd>
    </div>
  </dl>
</template>
