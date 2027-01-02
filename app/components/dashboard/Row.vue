<script setup lang="ts">
/**
 * One line of a dashboard list: what it is, a smaller line about it, and its
 * amount or date on the right. Used inside <ul class="divide-y divide-default">.
 * The smaller line can be replaced with the `detail` slot, and anything after
 * the amount goes in the default slot.
 */
defineProps<{
  label: string
  detail?: string
  value?: string | number
  to?: string
  /** Opens in a new tab: a page outside the app. */
  external?: boolean
  /** For totals and leftovers, which matter less than the rows above them. */
  quiet?: boolean
  detailLate?: boolean
  valueLate?: boolean
}>()
const slots = useSlots()
</script>

<template>
  <li class="flex items-center justify-between gap-4 py-2 first:pt-0 last:pb-0 text-sm">
    <div class="min-w-0">
      <NuxtLink v-if="to" :to="to" :external="external" :target="external ? '_blank' : undefined" :title="label" class="block truncate text-highlighted hover:text-primary hover:underline">
        {{ label }}
      </NuxtLink>
      <div v-else class="truncate" :class="quiet ? 'text-muted' : 'text-highlighted'" :title="label">
        {{ label }}
      </div>
      <div v-if="detail || slots.detail" class="truncate text-xs" :class="detailLate ? 'text-error' : 'text-muted'">
        <slot name="detail">
          {{ detail }}
        </slot>
      </div>
    </div>
    <div class="flex items-center gap-3 shrink-0">
      <span v-if="value !== undefined" class="tabular-nums whitespace-nowrap" :class="valueLate ? 'text-error' : quiet ? 'text-muted' : 'text-highlighted'">{{ value }}</span>
      <slot />
    </div>
  </li>
</template>
