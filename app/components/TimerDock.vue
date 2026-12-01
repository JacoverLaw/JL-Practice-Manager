<script setup lang="ts">
import { billableMinutes, formatClock, formatHours, parseTimerClock } from '#shared/time'
import type { Timer } from '~/composables/useTimers'

/** Sidebar control for timers: shows the running clock and opens the full list. */
defineProps<{ collapsed?: boolean }>()

const { timers, running, tick, load, seconds, clock, create, update, discard, log } = useTimers()
const { options: matterOptions, load: loadMatters } = useMatterOptions()
const toast = useToast()
const timeChanged = useState('time-changed', () => 0)
const open = ref(false)
const needsMatter = ref<string | null>(null)

let interval: ReturnType<typeof setInterval> | undefined
onMounted(async () => {
  await load().catch(() => {})
  interval = setInterval(() => { tick.value = Date.now() }, 1000)
})
onBeforeUnmount(() => clearInterval(interval))
watch(open, (v) => { if (v) loadMatters().catch(() => {}) })

const shown = computed(() => running.value ?? timers.value.at(-1) ?? null)

async function guard(fn: () => Promise<unknown>) {
  try {
    await fn()
  }
  catch (e: any) {
    toast.add({ title: e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'That did not work', color: 'error' })
    await load().catch(() => {})
  }
}

const add = () => guard(async () => {
  await create()
  open.value = true
})
const toggle = (t: Timer) => guard(() => update(t.id, { action: t.startedAt ? 'pause' : 'start' }))
const setMatter = (t: Timer, matterId: string | undefined) => {
  if (matterId) needsMatter.value = null
  return guard(() => update(t.id, { matterId: matterId ?? null }))
}
const setDescription = (t: Timer, description: string) => {
  if (description !== t.description) return guard(() => update(t.id, { description }))
}

// Changing the time on a timer
const editingClock = ref<string | null>(null)
const clockText = ref('')
const clockError = ref(false)
function editClock(t: Timer) {
  editingClock.value = t.id
  clockText.value = formatClock(seconds(t))
  clockError.value = false
}
function saveClock(t: Timer) {
  if (editingClock.value !== t.id) return
  const secs = parseTimerClock(clockText.value)
  if (secs === null) return void (clockError.value = true)
  editingClock.value = null
  if (secs !== seconds(t)) return guard(() => update(t.id, { seconds: secs }))
}

function logTimer(t: Timer) {
  if (!t.matterId) {
    needsMatter.value = t.id
    return
  }
  const minutes = billableMinutes(seconds(t))
  return guard(async () => {
    await log(t.id, { matterId: t.matterId!, workedOn: today(), description: t.description, billable: true })
    toast.add({ title: `Logged ${formatHours(minutes)} h to ${t.matterLabel}`, description: 'Edit it any time under Time and expenses.', color: 'success' })
    // Lets an open Time page pick up the new entry.
    timeChanged.value++
  })
}
</script>

<template>
  <div>
    <UButton
      v-if="!shown"
      color="neutral"
      variant="outline"
      icon="i-lucide-timer"
      :label="collapsed ? undefined : 'Start a timer'"
      :square="collapsed"
      block
      @click="add"
    />
    <div v-else-if="collapsed" class="flex justify-center">
      <UButton
        :color="running ? 'primary' : 'neutral'"
        :variant="running ? 'soft' : 'outline'"
        icon="i-lucide-timer"
        square
        :aria-label="`Timers, ${clock(shown)}`"
        @click="open = true"
      />
    </div>
    <div v-else class="rounded-lg border border-default p-2" :class="running ? 'bg-primary/5 border-primary/30' : ''">
      <div class="flex items-center gap-2">
        <UButton
          :color="shown.startedAt ? 'primary' : 'neutral'"
          :variant="shown.startedAt ? 'solid' : 'outline'"
          size="xs"
          square
          :icon="shown.startedAt ? 'i-lucide-pause' : 'i-lucide-play'"
          :aria-label="shown.startedAt ? 'Pause timer' : 'Start timer'"
          @click="toggle(shown)"
        />
        <button type="button" class="flex-1 min-w-0 text-left" @click="open = true">
          <div class="font-mono text-sm tabular-nums" :class="shown.startedAt ? 'text-primary font-semibold' : 'text-muted'">
            {{ clock(shown) }}
          </div>
          <div class="text-xs text-muted truncate">
            {{ shown.matterLabel || shown.description || 'No matter yet' }}
          </div>
        </button>
        <UBadge v-if="timers.length > 1" color="neutral" variant="subtle" size="sm" :label="String(timers.length)" class="cursor-pointer" @click="open = true" />
      </div>
    </div>

    <USlideover v-model:open="open" title="Timers" description="One runs at a time. Starting another pauses the rest.">
      <template #body>
        <div class="space-y-3">
          <div
            v-for="t in timers"
            :key="t.id"
            class="rounded-lg border p-3 space-y-2"
            :class="t.startedAt ? 'border-primary/40 bg-primary/5' : 'border-default'"
          >
            <div class="flex items-center gap-2">
              <UButton
                :color="t.startedAt ? 'primary' : 'neutral'"
                :variant="t.startedAt ? 'solid' : 'outline'"
                square
                :icon="t.startedAt ? 'i-lucide-pause' : 'i-lucide-play'"
                :aria-label="t.startedAt ? 'Pause' : 'Start'"
                @click="toggle(t)"
              />
              <div v-if="editingClock === t.id" class="flex-1 flex items-center gap-1">
                <UInput
                  v-model="clockText"
                  autofocus
                  size="sm"
                  class="w-28 font-mono"
                  aria-label="Time on this timer"
                  :color="clockError ? 'error' : undefined"
                  :highlight="clockError"
                  @keydown.enter.prevent="saveClock(t)"
                  @keydown.esc.stop="editingClock = null"
                />
                <UButton size="xs" icon="i-lucide-check" aria-label="Save time" @click="saveClock(t)" />
                <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-x" aria-label="Cancel" @click="editingClock = null" />
              </div>
              <button
                v-else
                type="button"
                class="flex-1 text-left font-mono text-lg tabular-nums group/clock"
                :class="t.startedAt ? 'text-primary font-semibold' : ''"
                title="Change the time"
                @click="editClock(t)"
              >
                {{ clock(t) }}
                <UIcon name="i-lucide-pencil" class="size-3.5 text-muted opacity-50 group-hover/clock:opacity-100" />
              </button>
              <span class="text-xs text-muted">bills as {{ formatHours(billableMinutes(seconds(t))) }} h</span>
            </div>
            <USelectMenu
              :model-value="t.matterId ?? undefined"
              :items="matterOptions"
              :filter-fields="MATTER_FILTER_FIELDS"
              value-key="id"
              placeholder="Choose a matter"
              icon="i-lucide-briefcase"
              clear
              class="w-full"
              :color="needsMatter === t.id ? 'error' : undefined"
              :highlight="needsMatter === t.id"
              @update:model-value="(v: string | null | undefined) => setMatter(t, v ?? undefined)"
            />
            <p v-if="editingClock === t.id" class="text-xs" :class="clockError ? 'text-error' : 'text-muted'">
              Enter a time like 1:15:00, 0:45, 45m or 1.5 (hours), up to 24 hours.
            </p>
            <p v-if="needsMatter === t.id" class="text-xs text-error">
              Choose a matter before logging this time.
            </p>
            <UTextarea
              :model-value="t.description"
              placeholder="What are you working on?"
              :rows="1"
              autoresize
              class="w-full"
              @blur="(e: FocusEvent) => setDescription(t, (e.target as HTMLTextAreaElement).value.trim())"
            />
            <div class="flex justify-between">
              <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-trash-2" label="Discard" @click="guard(() => discard(t.id))" />
              <UButton size="xs" icon="i-lucide-check" label="Log time" @click="logTimer(t)" />
            </div>
          </div>
          <p v-if="!timers.length" class="text-sm text-muted">
            No timers. Start one for each thing you are juggling and switch between them as you go.
          </p>
          <UButton color="neutral" variant="outline" icon="i-lucide-plus" label="New timer" block @click="add" />
        </div>
      </template>
    </USlideover>
  </div>
</template>
