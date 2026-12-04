<script setup lang="ts">
import type { NotionNote } from '#shared/notion'

/** Notes from a matter's Client Hub page, newest first. `compact` shows the latest few. */
const props = defineProps<{ notes: NotionNote[], compact?: boolean }>()
defineEmits<{ all: [] }>()
const shown = computed(() => props.compact ? props.notes.slice(0, 4) : props.notes)
</script>

<template>
  <div>
    <ul v-if="shown.length" class="divide-y divide-default">
      <li v-for="n in shown" :key="n.id">
        <a :href="n.url" target="_blank" rel="noopener" class="group py-2.5 flex items-center gap-3">
          <UIcon name="i-lucide-file-text" class="size-4 shrink-0 text-dimmed" aria-hidden="true" />
          <span class="flex-1 min-w-0 truncate font-medium text-highlighted group-hover:underline">{{ n.title }}</span>
          <UBadge v-if="n.type" color="neutral" variant="subtle" size="sm" :label="n.type" />
          <span class="text-sm text-muted tabular-nums whitespace-nowrap">{{ notionDay(n.date) }}</span>
          <UIcon name="i-lucide-external-link" class="size-3.5 text-dimmed group-hover:text-default" aria-hidden="true" />
        </a>
      </li>
    </ul>
    <p v-else class="text-sm text-muted py-2">
      No notes on this page yet.
    </p>
    <UButton v-if="compact && notes.length > shown.length" color="neutral" variant="link" class="px-0 mt-1" :label="`All ${notes.length} notes`" @click="$emit('all')" />
  </div>
</template>
