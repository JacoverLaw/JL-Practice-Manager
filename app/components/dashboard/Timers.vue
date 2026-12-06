<script setup lang="ts">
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
</script>

<template>
  <div class="flex flex-col gap-2 flex-1">
    <p v-if="loaded && !list.length" class="text-sm text-muted">
      No timers. Start one here or with T anywhere in the app.
    </p>
    <div
      v-for="t in list" :key="t.id"
      class="flex items-center gap-3 rounded-md px-3 py-2"
      :class="t.startedAt ? 'bg-primary/10 ring-1 ring-primary/30' : ''"
    >
      <button type="button" class="flex-1 min-w-0 text-start" @click="openTimer(t.id)">
        <div class="text-sm font-medium truncate">{{ t.matterLabel ?? 'No matter yet' }}</div>
        <div class="text-xs text-muted truncate">{{ t.description || (t.startedAt ? 'Running' : 'Paused') }}</div>
      </button>
      <span class="tabular-nums font-semibold" :class="t.startedAt ? 'text-primary text-lg' : 'text-muted'">{{ clock(t) }}</span>
      <UButton
        size="sm" color="neutral" variant="outline"
        :icon="t.startedAt ? 'i-lucide-pause' : 'i-lucide-play'"
        :aria-label="t.startedAt ? 'Pause' : 'Resume'"
        @click="toggle(t.id, !!t.startedAt)"
      />
    </div>
    <div class="flex gap-2 mt-auto pt-1">
      <UButton size="sm" icon="i-lucide-plus" label="New timer" @click="guard(() => startFor(null))" />
      <UButton v-if="running" size="sm" color="neutral" variant="outline" label="Log time" @click="openTimer(running.id)" />
    </div>
  </div>
</template>
