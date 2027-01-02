<script setup lang="ts">
import { addDays, CaptureRunInput, type CaptureItemView, type DraftEntry } from '#shared/timeCapture'
import { formatHours } from '#shared/time'
import type { LoggedEntry } from '~/components/CaptureDraft.vue'

definePageMeta({ area: 'practice' })

/**
 * Drafts time entries from a day's sent email and meetings. Nothing is read
 * until the button is pressed; what was read stays here for review until it
 * is turned into time or dismissed.
 */
interface CaptureData {
  connected: boolean
  account: string | null
  options: { gmail: boolean, calendar: boolean }
  items: CaptureItemView[]
  drafts: DraftEntry[]
  logged: LoggedEntry[]
  acceptedCount: number
}

const toast = useToast()
const route = useRoute()
const day = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null
const from = ref(day(route.query.from) ?? today())
const to = ref(day(route.query.to) ?? from.value)
watch([from, to], ([f, t]) => {
  if (t < f) to.value = f
  navigateTo({ query: { from: from.value, to: to.value } }, { replace: true })
})

const { load: loadMatters } = useMatterOptions()
onMounted(() => loadMatters().catch(() => {}))

const { data, refresh, status, error } = await useFetch<CaptureData>('/api/time-capture', { query: computed(() => ({ from: from.value, to: to.value })) })

// Why these dates can't be read, such as too many days at once.
const rangeProblem = computed(() => CaptureRunInput.safeParse({ from: from.value, to: to.value }).error?.issues[0]?.message)

const reading = ref(false)
async function read() {
  reading.value = true
  try {
    const res = await $fetch<CaptureData & { read: number, stored: number }>('/api/time-capture/run', { method: 'POST', body: { from: from.value, to: to.value } })
    data.value = { ...data.value!, ...res }
    toast.add({
      title: res.drafts.length ? `${res.drafts.length} draft ${res.drafts.length === 1 ? 'entry' : 'entries'} to review` : 'Nothing new to draft',
      description: `Read ${res.read} sent ${res.read === 1 ? 'email or meeting' : 'emails and meetings'}.`,
      color: 'success'
    })
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not read Gmail and Calendar', color: 'error' })
  }
  finally {
    reading.value = false
  }
}

const timeChanged = useState('time-changed', () => 0)
function accepted(ids: string[]) {
  drop(ids)
  timeChanged.value++
  toast.add({ title: 'Time added', color: 'success' })
  refresh()
}
async function dismissed(ids: string[], skip: string | null) {
  try {
    await $fetch('/api/time-capture/dismiss', { method: 'POST', body: { itemIds: ids, skip } })
    drop(ids)
    toast.add({
      title: skip ? `Dismissed, and ${skip} will be skipped from now on` : 'Dismissed',
      color: 'neutral',
      actions: skip ? [] : [{ label: 'Undo', onClick: () => restore(ids) }]
    })
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not dismiss', color: 'error' })
  }
}
async function restore(ids: string[]) {
  await $fetch('/api/time-capture/restore', { method: 'POST', body: { itemIds: ids } })
  await refresh()
}
/** Takes items out of view straight away; a draft with some items left keeps those. */
function drop(ids: string[]) {
  if (!data.value) return
  const gone = new Set(ids)
  data.value = {
    ...data.value,
    items: data.value.items.filter(i => !gone.has(i.id)),
    drafts: data.value.drafts.map(d => ({ ...d, itemIds: d.itemIds.filter(id => !gone.has(id)) })).filter(d => d.itemIds.length)
  }
}

const itemsOf = (d: DraftEntry) => d.itemIds.map(id => data.value!.items.find(i => i.id === id)!).filter(Boolean)
const byDay = computed(() => {
  const out = new Map<string, DraftEntry[]>()
  for (const d of data.value?.drafts ?? []) out.set(d.workedOn, [...(out.get(d.workedOn) ?? []), d])
  return [...out]
})
const loggedOn = (d: string) => (data.value?.logged ?? []).filter(e => e.workedOn === d).reduce((n, e) => n + e.minutes, 0)
const dayLabel = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
const fmtDay = (d: string) => dayLabel.format(new Date(`${d}T00:00:00Z`))

function shift(n: number) {
  from.value = addDays(from.value, n)
  to.value = from.value
}
const QUICK = computed(() => {
  const t = today()
  const monday = addDays(t, -((new Date(`${t}T12:00:00Z`).getUTCDay() + 6) % 7))
  return [
    { label: 'Today', onSelect: () => { from.value = t; to.value = t } },
    { label: 'Yesterday', onSelect: () => { from.value = addDays(t, -1); to.value = addDays(t, -1) } },
    { label: 'This week so far', onSelect: () => { from.value = monday; to.value = t } }
  ]
})
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Capture time" :parent="{ label: 'Time and expenses', to: '/time' }" />
    </template>
    <template #body>
      <div class="max-w-4xl space-y-5">
        <UAlert
          v-if="data && !data.connected"
          color="neutral"
          variant="subtle"
          icon="i-lucide-mail-search"
          title="Connect Gmail and Calendar to draft time from them"
          description="It is a one-time setup in Settings, Integrations, done on the Mac Mini."
          :actions="[{ label: 'Set it up', to: '/settings/integrations?i=google', color: 'neutral', variant: 'outline' }]"
        />

        <div class="flex flex-wrap items-end gap-2">
          <UButton color="neutral" variant="outline" icon="i-lucide-chevron-left" aria-label="Day before" @click="shift(-1)" />
          <UFormField label="From">
            <UInput v-model="from" type="date" aria-label="From" />
          </UFormField>
          <UFormField label="To">
            <UInput v-model="to" type="date" :min="from" aria-label="To" />
          </UFormField>
          <UButton color="neutral" variant="outline" icon="i-lucide-chevron-right" aria-label="Day after" @click="shift(1)" />
          <UDropdownMenu :items="QUICK">
            <UButton color="neutral" variant="ghost" label="Quick dates" trailing-icon="i-lucide-chevron-down" />
          </UDropdownMenu>
          <span class="flex-1" />
          <UButton
            icon="i-lucide-mail-search"
            :label="data?.options.gmail && data?.options.calendar ? 'Read email and calendar' : data?.options.gmail ? 'Read sent email' : 'Read calendar'"
            :loading="reading"
            :disabled="!data?.connected"
            @click="read"
          />
        </div>
        <p v-if="data?.connected" class="text-sm text-muted">
          Reads sent mail and finished meetings in {{ data.account }} for these days. Run it again any time; what you already added or dismissed is not offered again.
          <template v-if="data.acceptedCount">
            {{ data.acceptedCount }} {{ data.acceptedCount === 1 ? 'item' : 'items' }} from these days already turned into time.
          </template>
        </p>

        <UAlert
          v-if="error"
          color="error"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          title="These days could not be loaded."
          :description="rangeProblem && `${rangeProblem}.`"
          :actions="rangeProblem ? [] : [{ label: 'Try again', color: 'neutral', variant: 'outline', onClick: () => refresh() }]"
        />
        <div v-else-if="status === 'pending' && !data" class="py-10 text-center text-muted">
          Loading…
        </div>
        <div v-else-if="!byDay.length && data?.connected" class="rounded-lg border border-dashed border-default py-12 text-center text-muted">
          <UIcon name="i-lucide-inbox" class="size-6 mb-2" />
          <p>No drafts waiting for these days.</p>
          <p class="text-sm">
            Press <span class="text-default">Read email and calendar</span> to look.
          </p>
        </div>

        <section v-for="[d, drafts] in byDay" :key="d" class="space-y-3">
          <div class="flex items-baseline gap-3">
            <h2 class="font-semibold text-highlighted">
              {{ fmtDay(d) }}
            </h2>
            <span class="text-sm text-muted">{{ drafts.length }} {{ drafts.length === 1 ? 'draft' : 'drafts' }} · {{ formatHours(loggedOn(d)) }} h already logged</span>
          </div>
          <CaptureDraft
            v-for="draft in drafts"
            :key="draft.key + draft.itemIds.length"
            :draft="draft"
            :items="itemsOf(draft)"
            :logged="data!.logged"
            @accepted="accepted"
            @dismissed="dismissed"
          />
        </section>
      </div>
    </template>
  </UDashboardPanel>
</template>
