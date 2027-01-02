<script setup lang="ts">
import type { Timer } from '~/composables/useTimers'

/** The signed-in person's timers, the same ones as in the top bar. */
const { timers, loaded, running, load, clock, update, startFor, menuOpen, selected } = useTimers()
const toast = useToast()
onMounted(() => { if (!loaded.value) load().catch(() => {}) })

const list = computed(() => [...timers.value].sort((a, b) => Number(!!b.startedAt) - Number(!!a.startedAt)).slice(0, 4))

async function guard(fn: () => Promise<unknown>) {
  try { await fn() }
  catch (e: any) { toast.add({ title: e?.data?.statusMessage || 'That did not work', color: 'error' }) }
}
const toggle = (id: string, isRunning: boolean) => guard(() => update(id, { action: isRunning ? 'pause' : 'start' }))
function openTimer(id: string) {
  selected.value = id
  menuOpen.value = true
}
/** What the timer is for under the matter's name: the work, then the client when the matter does not name them. */
function detail(t: Timer) {
  const tail = ` · ${t.matterTitle}`
  const client = t.matterLabel?.endsWith(tail) ? t.matterLabel.slice(0, -tail.length) : ''
  return [t.description || (t.startedAt ? 'Running' : 'Paused'), client].filter(Boolean).join(' · ')
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <p v-if="loaded && !list.length" class="text-sm text-muted">
      No timers. Start one here or with T anywhere in the app.
    </p>
    <ul v-if="list.length" class="divide-y divide-default">
      <li v-for="t in list" :key="t.id" class="flex items-center gap-3 py-2 first:pt-0 last:pb-0 text-sm">
        <button type="button" class="group flex-1 min-w-0 text-start" :title="t.matterLabel ?? undefined" @click="openTimer(t.id)">
          <span class="block truncate text-highlighted group-hover:text-primary" :class="t.startedAt ? 'font-medium' : ''">{{ t.matterTitle ?? 'No matter yet' }}</span>
          <span class="block truncate text-xs text-muted">{{ detail(t) }}</span>
        </button>
        <span class="tabular-nums" :class="t.startedAt ? 'font-semibold text-primary' : 'text-muted'">{{ clock(t) }}</span>
        <UButton
          size="sm" square :color="t.startedAt ? 'primary' : 'neutral'" :variant="t.startedAt ? 'solid' : 'outline'"
          :icon="t.startedAt ? 'i-lucide-pause' : 'i-lucide-play'"
          :aria-label="`${t.startedAt ? 'Pause' : 'Resume'} ${t.matterTitle ?? 'timer'}`"
          @click="toggle(t.id, !!t.startedAt)"
        />
      </li>
    </ul>
    <div class="flex gap-2">
      <UButton size="sm" color="neutral" variant="outline" icon="i-lucide-plus" label="New timer" @click="guard(() => startFor(null))" />
      <UButton v-if="running" size="sm" color="neutral" variant="outline" label="Log time" @click="openTimer(running.id)" />
    </div>
  </div>
</template>
