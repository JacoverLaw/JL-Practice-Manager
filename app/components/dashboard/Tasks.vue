<script setup lang="ts">
/** Notion tasks overdue or due within a week. Loaded on its own, as Notion can be slow. */
const { data, status, refresh } = useLazyFetch('/api/dashboard/tasks', { server: false })
const today = new Date().toLocaleDateString('en-CA')
function dueLabel(day: string) {
  if (day === today) return 'Today'
  const d = new Date(`${day}T12:00:00`)
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div v-if="status === 'pending' && !data" class="space-y-2">
      <USkeleton v-for="i in 4" :key="i" class="h-5 w-full" />
    </div>
    <template v-else-if="data">
      <p v-if="!data.connected" class="text-sm text-muted">
        Notion is not connected. <NuxtLink to="/settings/notion" class="text-primary hover:underline">Connect it</NuxtLink> to see your tasks here.
      </p>
      <div v-else-if="data.problem" class="text-sm text-muted flex items-center gap-2">
        Notion could not be read: {{ data.problem }}
        <UButton size="xs" color="neutral" variant="ghost" label="Try again" @click="refresh()" />
      </div>
      <p v-else-if="!data.rows.length" class="text-sm text-muted">Nothing due in the next week.</p>
      <ul v-else class="divide-y divide-default text-sm">
        <li v-for="t in data.rows" :key="t.id" class="flex items-start justify-between gap-3 py-1.5">
          <span class="min-w-0">
            <span class="font-medium" :class="t.overdue ? 'text-error' : ''">{{ dueLabel(t.due) }}</span>
            <span class="text-muted"> · </span>
            <a :href="t.url" target="_blank" rel="noopener" class="hover:text-primary">{{ t.name }}</a>
            <NuxtLink v-if="t.matter" :to="`/matters/${t.matter.id}`" class="text-muted hover:text-primary"> · {{ t.matter.title }}</NuxtLink>
            <span v-else-if="t.tags.length" class="text-muted"> · {{ t.tags.join(', ') }}</span>
          </span>
          <span v-if="t.overdue" class="text-xs text-error whitespace-nowrap">Overdue</span>
        </li>
      </ul>
      <div v-if="data.more" class="text-xs text-muted">{{ data.more }} more due this week</div>
    </template>
  </div>
</template>
