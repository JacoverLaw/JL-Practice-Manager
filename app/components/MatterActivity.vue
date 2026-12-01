<script setup lang="ts">
import { ACTIVITY_KINDS, formatCents, type ActivityKind } from '#shared/practice'
import { formatHours } from '#shared/time'
import type { MatterEvent } from '~~/server/utils/matterOverview'

/**
 * A matter's timeline, grouped by day. `compact` shows the latest few with no
 * filters; otherwise it can be narrowed by kind and paged.
 */
const props = defineProps<{ matterId: string, compact?: boolean }>()
defineEmits<{ all: [] }>()

const size = computed(() => props.compact ? 8 : 50)
const kinds = ref<ActivityKind[]>([])
const rows = ref<MatterEvent[]>([])
const more = ref(false)
const loading = ref(false)

async function load(reset = true) {
  loading.value = true
  try {
    const res = await $fetch<{ rows: MatterEvent[], more: boolean }>(`/api/matters/${props.matterId}/activity`, {
      query: { limit: size.value, offset: reset ? 0 : rows.value.length, kinds: kinds.value.join(',') || undefined }
    })
    rows.value = reset ? res.rows : [...rows.value, ...res.rows]
    more.value = res.more
  }
  finally {
    loading.value = false
  }
}
// Exposed before the first await, or the parent never receives it.
defineExpose({ refresh: () => load() })
await load()
watch([() => props.matterId, kinds], () => load())

const toggle = (k: ActivityKind) => kinds.value = kinds.value.includes(k) ? kinds.value.filter(x => x !== k) : [...kinds.value, k]
const ICON = Object.fromEntries(ACTIVITY_KINDS.map(k => [k.value, k.icon])) as Record<ActivityKind, string>
const TONE: Record<ActivityKind, string> = {
  time: 'bg-info/10 text-info', expense: 'bg-warning/10 text-warning', invoice: 'bg-primary/10 text-primary', payment: 'bg-success/10 text-success',
  trust: 'bg-success/10 text-success', email: 'bg-elevated text-muted', note: 'bg-elevated text-muted', matter: 'bg-elevated text-muted'
}
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const days = computed(() => {
  const out: { date: string, label: string, rows: MatterEvent[] }[] = []
  for (const r of rows.value) {
    const last = out.at(-1)
    if (last?.date === r.date) last.rows.push(r)
    else out.push({ date: r.date, label: dayFmt.format(new Date(`${r.date}T00:00:00Z`)), rows: [r] })
  }
  return out
})
const linkOf = (r: MatterEvent) => r.invoiceId && ['invoice', 'payment', 'email'].includes(r.kind) ? `/billing/${r.invoiceId}` : undefined
const amount = (r: MatterEvent) => r.kind === 'time'
  ? [r.minutes ? `${formatHours(r.minutes)}h` : '', r.cents ? formatCents(r.cents) : ''].filter(Boolean).join(' · ')
  : r.cents == null ? '' : formatCents(r.cents)
</script>

<template>
  <div>
    <div v-if="!compact" class="flex flex-wrap items-center gap-1.5 mb-4">
      <UButton size="xs" :color="kinds.length ? 'neutral' : 'primary'" :variant="kinds.length ? 'outline' : 'subtle'" label="Everything" @click="kinds = []" />
      <UButton
        v-for="k in ACTIVITY_KINDS.filter(k => k.value !== 'matter')" :key="k.value" size="xs" :icon="k.icon" :label="k.label"
        :color="kinds.includes(k.value) ? 'primary' : 'neutral'" :variant="kinds.includes(k.value) ? 'subtle' : 'outline'" @click="toggle(k.value)"
      />
    </div>

    <div v-for="d in days" :key="d.date" class="mb-3 last:mb-0">
      <div class="text-xs font-medium text-muted uppercase tracking-wide mb-1.5">
        {{ d.label }}
      </div>
      <ul class="space-y-1">
        <li v-for="r in d.rows" :key="r.kind + r.id">
          <component :is="linkOf(r) ? resolveComponent('NuxtLink') : 'div'" :to="linkOf(r)" class="flex items-start gap-3 rounded-md px-2 py-1.5 -mx-2" :class="linkOf(r) ? 'hover:bg-elevated/50' : ''">
            <span class="mt-0.5 size-7 shrink-0 rounded-full flex items-center justify-center" :class="TONE[r.kind]">
              <UIcon :name="ICON[r.kind]" class="size-4" />
            </span>
            <span class="flex-1 min-w-0">
              <span class="block text-sm text-highlighted" :class="compact ? 'truncate' : 'whitespace-pre-line'">{{ r.title || 'No description' }}</span>
              <span v-if="r.detail || r.who" class="block text-xs text-muted" :class="compact ? 'truncate' : 'whitespace-pre-line'">{{ [r.detail, r.who].filter(Boolean).join(' · ') }}</span>
            </span>
            <span class="text-sm tabular-nums whitespace-nowrap" :class="r.kind === 'payment' ? 'text-success' : 'text-muted'">{{ amount(r) }}</span>
          </component>
        </li>
      </ul>
    </div>

    <p v-if="!rows.length && !loading" class="text-sm text-muted py-6 text-center">
      {{ kinds.length ? 'Nothing of that kind on this matter.' : 'Nothing has happened on this matter yet.' }}
    </p>
    <div v-if="more" class="mt-3">
      <UButton v-if="compact" color="neutral" variant="link" class="px-0" label="See the whole timeline" trailing-icon="i-lucide-arrow-right" @click="$emit('all')" />
      <UButton v-else color="neutral" variant="outline" size="sm" label="Show more" :loading="loading" @click="load(false)" />
    </div>
  </div>
</template>
