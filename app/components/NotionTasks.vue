<script setup lang="ts">
import { dueState, type NotionTask } from '#shared/notion'

/** Open tasks from Notion. `compact` shows the next few with a way to see the rest. */
const props = defineProps<{ tasks: NotionTask[], compact?: boolean }>()
defineEmits<{ all: [] }>()

const today = firmToday()
// Sub-tasks sit under the task they belong to when that task is in the list too.
const ordered = computed(() => {
  const ids = new Set(props.tasks.map(t => t.id))
  const tops = props.tasks.filter(t => !t.parentId || !ids.has(t.parentId))
  return tops.flatMap(t => [{ ...t, sub: false }, ...props.tasks.filter(c => c.parentId === t.id).map(c => ({ ...c, sub: true }))])
})
const shown = computed(() => props.compact ? ordered.value.slice(0, 5) : ordered.value)
const DUE = {
  overdue: 'text-error font-medium', today: 'text-warning font-medium', soon: 'text-default', later: 'text-muted', none: 'text-dimmed'
} as const
const PRIORITY = { high: 'error', medium: 'warning', low: 'neutral' } as const
const priorityColor = (p: string | null) => PRIORITY[(p ?? '').toLowerCase() as keyof typeof PRIORITY] ?? 'neutral'
function dueWords(t: NotionTask) {
  const s = dueState(t.due, today)
  if (s === 'none') return 'No date'
  if (s === 'today') return 'Today'
  return s === 'overdue' ? `Overdue · ${notionDay(t.due)}` : notionDay(t.due)
}
</script>

<template>
  <div>
    <ul v-if="shown.length" class="divide-y divide-default">
      <li v-for="t in shown" :key="t.id" class="py-2.5 flex items-start gap-3" :class="t.sub ? 'pl-7' : ''">
        <UIcon name="i-lucide-circle" class="size-4 mt-0.5 shrink-0 text-dimmed" aria-hidden="true" />
        <div class="flex-1 min-w-0">
          <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
            <a :href="t.appLink || t.url" :target="t.appLink ? undefined : '_blank'" rel="noopener" class="font-medium text-highlighted hover:underline" :title="t.appLink ? 'Open in ASJTasks' : 'Open in Notion'">{{ t.name }}</a>
            <UBadge v-if="t.priority" :color="priorityColor(t.priority)" variant="subtle" size="sm" :label="t.priority" />
            <UIcon v-if="t.repeat" name="i-lucide-repeat" class="size-3.5 text-muted" :title="`Repeats: ${t.repeat}`" />
          </div>
          <p v-if="t.notes && !compact" class="text-sm text-muted whitespace-pre-line line-clamp-3">
            {{ t.notes }}
          </p>
          <a v-if="t.link && !compact" :href="t.link" target="_blank" rel="noopener" class="text-sm text-primary hover:underline break-all">{{ t.link }}</a>
        </div>
        <span class="text-sm tabular-nums whitespace-nowrap" :class="DUE[dueState(t.due, today)]">{{ dueWords(t) }}</span>
        <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-external-link" :to="t.url" target="_blank" :aria-label="`Open ${t.name} in Notion`" />
      </li>
    </ul>
    <p v-else class="text-sm text-muted py-2">
      No open tasks.
    </p>
    <UButton v-if="compact && ordered.length > shown.length" color="neutral" variant="link" class="px-0 mt-1" :label="`All ${ordered.length} open tasks`" @click="$emit('all')" />
  </div>
</template>
