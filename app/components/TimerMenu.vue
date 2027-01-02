<script setup lang="ts">
import { billableMinutes, formatClock, formatHours, parseTimerClock } from '#shared/time'
import type { Timer } from '~/composables/useTimers'

/**
 * Timers in the top bar of every page. The button shows the running (or
 * latest) timer; it opens a menu to switch, edit and log all of them.
 * Keys: T opens or closes the menu, Shift+T pauses or resumes.
 */
const { timers, running, shown, tick, load, seconds, clock, create, update, discard, log, menuOpen: open, selected } = useTimers()
const { options: matterOptions, load: loadMatters } = useMatterOptions()
const toast = useToast()
const route = useRoute()
const timeChanged = useState('time-changed', () => 0)
const needsMatter = ref<string | null>(null)
/** What is typed in each description box, so Log time uses it even before the box saves. */
const drafts = reactive<Record<string, string>>({})

let interval: ReturnType<typeof setInterval> | undefined
onMounted(async () => {
  await load().catch(() => {})
  interval = setInterval(() => { tick.value = Date.now() }, 1000)
})
onBeforeUnmount(() => clearInterval(interval))
watch(() => route.fullPath, () => { open.value = false })

const current = computed(() => timers.value.find(t => t.id === selected.value) ?? shown.value)

watch(open, (v) => {
  if (!v) return void (selected.value = null)
  loadMatters().catch(() => {})
  // Opening with no timers starts one, ready to fill in.
  if (!timers.value.length) return void add()
  if (!timers.value.some(t => t.id === selected.value)) selected.value = shown.value?.id ?? null
})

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
  selected.value = await create()
  open.value = true
})
const toggle = (t: Timer) => guard(() => update(t.id, { action: t.startedAt ? 'pause' : 'start' }))
const setMatter = (t: Timer, matterId: string | undefined) => {
  if (matterId) needsMatter.value = null
  return guard(() => update(t.id, { matterId: matterId ?? null }))
}
const descriptionOf = (t: Timer) => drafts[t.id] ?? t.description
const saveDescription = (t: Timer) => {
  const d = descriptionOf(t).trim()
  if (d !== t.description) return guard(() => update(t.id, { description: d }))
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
  const description = descriptionOf(t).trim()
  return guard(async () => {
    await log(t.id, { matterId: t.matterId!, workedOn: today(), description, billable: true })
    delete drafts[t.id]
    toast.add({ title: `Logged ${formatHours(minutes)} h to ${t.matterLabel}`, description: 'Edit it any time under Time and expenses.', color: 'success' })
    // Lets an open Time page pick up the new entry.
    timeChanged.value++
  })
}

function remove(t: Timer) {
  return guard(async () => {
    await discard(t.id)
    delete drafts[t.id]
  })
}

defineShortcuts({
  t: () => { open.value = !open.value },
  shift_t: () => {
    if (shown.value) toggle(shown.value)
    else add()
  }
})
// While a new matter is being added from the picker, the menu stays open behind it.
const addingMatter = ref(false)
</script>

<template>
  <UPopover v-model:open="open" :dismissible="!addingMatter" :content="{ align: 'end', sideOffset: 6 }" :ui="{ content: 'w-[min(28rem,calc(100vw-2rem))]' }">
    <!-- One element that stays put as the menu's anchor, whichever button shows inside it.
         Swapping the anchor itself (when the first timer starts) left the menu at the far left. -->
    <div class="flex">
      <UButton
        v-if="!shown"
        color="neutral"
        variant="outline"
        icon="i-lucide-timer"
        aria-label="Start a timer"
        title="Start a timer (T)"
      >
        <span class="hidden sm:inline">Start timer</span>
        <UKbd value="T" class="hidden lg:inline-flex" />
      </UButton>
      <div
        v-else
        class="flex items-center rounded-md ring ring-inset h-8 pl-0.5 pr-1 gap-0.5"
        :class="running ? 'ring-primary/40 bg-primary/10' : 'ring-accented'"
      >
        <UButton
          :color="shown.startedAt ? 'primary' : 'neutral'"
          :variant="shown.startedAt ? 'solid' : 'ghost'"
          size="xs"
          square
          :icon="shown.startedAt ? 'i-lucide-pause' : 'i-lucide-play'"
          :aria-label="shown.startedAt ? 'Pause timer' : 'Resume timer'"
          :title="shown.startedAt ? 'Pause (Shift+T)' : 'Resume (Shift+T)'"
          @click.stop.prevent="toggle(shown)"
        />
        <button
          type="button"
          class="flex items-center gap-2 min-w-0 pl-1.5 h-full text-sm"
          :aria-label="`Timers, ${clock(shown)}`"
          title="Timers (T)"
        >
          <span class="font-mono tabular-nums" :class="shown.startedAt ? 'text-primary font-semibold' : 'text-muted'">{{ clock(shown) }}</span>
          <span class="hidden md:inline truncate max-w-48 text-muted">{{ shown.matterLabel || shown.description || 'No matter yet' }}</span>
          <UBadge v-if="timers.length > 1" color="neutral" variant="subtle" size="sm" class="hidden sm:inline-flex" :label="String(timers.length)" />
          <UIcon name="i-lucide-chevron-down" class="size-4 text-dimmed shrink-0" />
        </button>
      </div>
    </div>

    <template #content>
      <div class="flex items-center justify-between gap-2 px-3 py-2 border-b border-default">
        <div>
          <p class="font-medium text-highlighted text-sm">
            Timers
          </p>
          <p class="text-xs text-muted">
            One runs at a time. Starting one pauses the rest.
          </p>
        </div>
        <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-plus" label="New timer" @click="add" />
      </div>

      <div class="max-h-[min(36rem,70vh)] overflow-y-auto p-2 space-y-1">
        <p v-if="!timers.length" class="text-sm text-muted p-2">
          No timers. Start one for each thing you are juggling and switch between them as you go.
        </p>
        <div
          v-for="t in timers"
          :key="t.id"
          class="rounded-lg border"
          :class="[
            t.startedAt ? 'border-primary/40 bg-primary/5' : 'border-default',
            current?.id === t.id ? '' : 'hover:bg-elevated/50'
          ]"
        >
          <!-- Every timer: start/pause, clock, what it is for -->
          <div class="flex items-center gap-2 p-2">
            <UButton
              :color="t.startedAt ? 'primary' : 'neutral'"
              :variant="t.startedAt ? 'solid' : 'outline'"
              size="sm"
              square
              :icon="t.startedAt ? 'i-lucide-pause' : 'i-lucide-play'"
              :aria-label="t.startedAt ? 'Pause' : 'Start'"
              @click="toggle(t)"
            />
            <div v-if="editingClock === t.id" class="flex items-center gap-1">
              <UInput
                v-model="clockText"
                autofocus
                size="sm"
                class="w-24 font-mono"
                aria-label="Time on this timer"
                :color="clockError ? 'error' : undefined"
                :highlight="clockError"
                @keydown.enter.prevent="saveClock(t)"
                @keydown.esc.stop.prevent="editingClock = null"
              />
              <UButton size="xs" icon="i-lucide-check" aria-label="Save time" @click="saveClock(t)" />
              <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-x" aria-label="Cancel" @click="editingClock = null" />
            </div>
            <button
              v-else
              type="button"
              class="font-mono tabular-nums group/clock flex items-center gap-1"
              :class="t.startedAt ? 'text-primary font-semibold' : ''"
              title="Change the time"
              @click="selected = t.id; editClock(t)"
            >
              {{ clock(t) }}
              <UIcon name="i-lucide-pencil" class="size-3 text-muted opacity-0 group-hover/clock:opacity-100 group-focus-visible/clock:opacity-100" />
            </button>
            <button
              v-if="editingClock !== t.id"
              type="button"
              class="flex-1 min-w-0 text-left"
              :aria-expanded="current?.id === t.id"
              @click="selected = t.id"
            >
              <span class="block truncate text-sm" :class="t.matterLabel ? 'text-highlighted' : 'text-muted'">{{ t.matterLabel || 'No matter yet' }}</span>
              <span v-if="current?.id !== t.id && descriptionOf(t)" class="block truncate text-xs text-muted">{{ descriptionOf(t) }}</span>
            </button>
            <span v-else class="flex-1" />
            <span class="text-xs text-muted shrink-0" title="Rounded up to the next tenth of an hour">{{ formatHours(billableMinutes(seconds(t))) }} h</span>
          </div>

          <!-- The chosen timer opens up for editing -->
          <div v-if="current?.id === t.id" class="px-2 pb-2 space-y-2">
            <p v-if="editingClock === t.id" class="text-xs" :class="clockError ? 'text-error' : 'text-muted'">
              Enter a time like 1:15:00, 0:45, 45m or 1.5 (hours), up to 24 hours.
            </p>
            <PickOrAdd
              :model-value="t.matterId ?? undefined"
              kind="matter"
              :items="matterOptions"
              :filter-fields="MATTER_FILTER_FIELDS"
              placeholder="Choose a matter"
              icon="i-lucide-briefcase"
              clear
              size="sm"
              class="w-full"
              :color="needsMatter === t.id ? 'error' : undefined"
              :highlight="needsMatter === t.id"
              @update:model-value="(v: string | null | undefined) => setMatter(t, v ?? undefined)"
              @adding="(on: boolean) => addingMatter = on"
            />
            <p v-if="needsMatter === t.id" class="text-xs text-error">
              Choose a matter before logging this time.
            </p>
            <UTextarea
              :model-value="descriptionOf(t)"
              placeholder="What are you working on?"
              :rows="1"
              autoresize
              size="sm"
              class="w-full"
              @update:model-value="(v: string | number) => { drafts[t.id] = String(v) }"
              @blur="saveDescription(t)"
              @keydown.meta.enter.prevent="logTimer(t)"
              @keydown.ctrl.enter.prevent="logTimer(t)"
            />
            <div class="flex justify-between">
              <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-trash-2" label="Discard" @click="remove(t)" />
              <UButton size="xs" icon="i-lucide-check" label="Log time" @click="logTimer(t)" />
            </div>
          </div>
        </div>
      </div>

      <div class="hidden sm:flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 border-t border-default text-xs text-muted">
        <span><UKbd value="T" /> open or close</span>
        <span><UKbd value="shift" /> <UKbd value="T" /> pause or resume</span>
        <span><UKbd value="meta" /> <UKbd value="enter" /> log time</span>
      </div>
    </template>
  </UPopover>
</template>
