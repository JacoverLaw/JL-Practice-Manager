<script setup lang="ts">
/**
 * The frame around one dashboard widget: its title and a link to the page it
 * comes from, plus, while the dashboard is being customized, the controls to
 * move it, change its width or hide it.
 */
defineProps<{
  title: string
  to?: string
  linkLabel?: string
  editing?: boolean
  size: 1 | 2 | 3
  first?: boolean
  last?: boolean
}>()
const emit = defineEmits<{ move: [by: -1 | 1], resize: [], hide: [] }>()
const WIDTH = { 1: 'One third wide', 2: 'Two thirds wide', 3: 'Full width' } as const
</script>

<template>
  <section class="rounded-lg border border-default bg-default p-4 flex flex-col gap-3 min-w-0" :class="editing ? 'outline-2 outline-dashed outline-primary/50 outline-offset-2' : ''">
    <div v-if="editing" class="-mx-2 -mt-2 flex items-center gap-1.5 rounded-md bg-primary/10 px-2 py-1 text-xs text-primary">
      <UIcon name="i-lucide-grip-vertical" class="size-4" />
      <span class="flex-1">{{ WIDTH[size] }}</span>
      <UButton size="xs" color="primary" variant="outline" icon="i-lucide-arrow-left" aria-label="Move earlier" :disabled="first" @click="emit('move', -1)" />
      <UButton size="xs" color="primary" variant="outline" icon="i-lucide-arrow-right" aria-label="Move later" :disabled="last" @click="emit('move', 1)" />
      <UButton size="xs" color="primary" variant="outline" icon="i-lucide-move-horizontal" label="Width" @click="emit('resize')" />
      <UButton size="xs" color="primary" variant="outline" icon="i-lucide-eye-off" label="Hide" @click="emit('hide')" />
    </div>
    <div class="flex items-baseline justify-between gap-2">
      <h2 class="font-semibold text-sm">
        {{ title }}
      </h2>
      <NuxtLink v-if="to" :to="to" class="text-xs text-primary hover:underline whitespace-nowrap">
        {{ linkLabel ?? 'Open' }} →
      </NuxtLink>
    </div>
    <slot />
  </section>
</template>
