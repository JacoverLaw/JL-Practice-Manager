<script setup lang="ts">
/**
 * The frame around one dashboard widget: its title and one button to the page
 * it comes from, plus, while the dashboard is being customized, the controls
 * to move it, change its width or hide it.
 */
defineProps<{
  title: string
  to?: string
  linkLabel?: string
  /** The button leads to work that is waiting, so it stands out from plain links. */
  action?: boolean
  /** The contents name themselves, so the title is left to screen readers. */
  untitled?: boolean
  editing?: boolean
  size: 1 | 2 | 3
  first?: boolean
  last?: boolean
}>()
const emit = defineEmits<{ move: [by: -1 | 1], resize: [], hide: [] }>()
const WIDTH = { 1: 'One third wide', 2: 'Two thirds wide', 3: 'Full width' } as const
</script>

<template>
  <section class="rounded-lg border bg-default p-4 flex flex-col gap-3 min-w-0" :class="editing ? 'border-accented border-dashed' : 'border-default'">
    <div v-if="editing" class="flex items-center gap-1.5 border-b border-default pb-3 text-xs text-muted">
      <span class="flex-1">{{ WIDTH[size] }}</span>
      <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-arrow-left" :aria-label="`Move ${title} earlier`" :disabled="first" @click="emit('move', -1)" />
      <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-arrow-right" :aria-label="`Move ${title} later`" :disabled="last" @click="emit('move', 1)" />
      <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-move-horizontal" label="Width" :aria-label="`Change width of ${title}`" @click="emit('resize')" />
      <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-eye-off" label="Hide" :aria-label="`Hide ${title}`" @click="emit('hide')" />
    </div>
    <div class="flex items-center justify-between gap-2 min-h-6" :class="untitled && !editing ? 'sr-only' : ''">
      <h2 class="font-semibold text-sm text-highlighted">
        {{ title }}
      </h2>
      <UButton
        v-if="to" :to="to" size="xs" color="neutral" :variant="action ? 'outline' : 'ghost'"
        :label="linkLabel ?? 'Open'" :trailing-icon="action ? undefined : 'i-lucide-chevron-right'"
        :class="action ? '' : 'text-muted -me-2'"
      />
    </div>
    <slot />
  </section>
</template>
