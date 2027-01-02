<script setup lang="ts">
/**
 * A few related figures in one card, the first leading. Used where a page opens
 * with its totals; a figure on its own uses DashboardFigure. `late` marks a
 * figure, and `warn` its line, that needs someone. A figure with `open` can be
 * clicked through to what it counts.
 */
defineProps<{ items: { label: string, value: string, detail?: string, late?: boolean, warn?: boolean, open?: () => void, testid?: string }[] }>()
</script>

<template>
  <dl class="grid grid-cols-2 gap-x-6 gap-y-4 rounded-lg border border-default bg-default p-4 md:flex md:gap-0">
    <div v-for="(f, n) in items" :key="f.label" class="min-w-0 md:flex-1" :class="n ? 'md:border-l md:border-default md:pl-6 md:pr-4' : 'md:pr-6'">
      <dt class="text-sm text-muted">
        <button v-if="f.open" type="button" class="text-left underline decoration-dotted underline-offset-4 hover:text-default" @click="f.open()">
          {{ f.label }}
        </button>
        <template v-else>
          {{ f.label }}
        </template>
      </dt>
      <dd class="flex min-h-8 items-center font-semibold" :class="[n ? 'text-lg' : 'text-2xl', f.late ? 'text-error' : 'text-highlighted']" :data-testid="f.testid">
        {{ f.value }}
      </dd>
      <dd v-if="f.detail" class="text-sm" :class="f.warn ? 'text-warning' : 'text-muted'">
        {{ f.detail }}
      </dd>
    </div>
  </dl>
</template>
