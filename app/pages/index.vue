<script setup lang="ts">
import { WIDGETS, addDays, type DashboardLayout, type LayoutWidget, type WidgetId } from '#shared/dashboard'

/**
 * The dashboard: a grid of widgets each person chooses and arranges for
 * themselves. Every role gets one, showing only the widgets for the parts of
 * the app it may open.
 */
const { user } = useUserSession()
const toast = useToast()
const META = Object.fromEntries(WIDGETS.map(w => [w.id, w])) as Record<WidgetId, typeof WIDGETS[number]>
/** Widgets that fetch for themselves rather than through /api/dashboard. */
const OWN_DATA: WidgetId[] = ['timers', 'tasks']

const { data: saved } = await useFetch<DashboardLayout>('/api/dashboard/layout')
const layout = ref<LayoutWidget[]>(saved.value?.widgets ?? [])
watch(saved, v => { if (v) layout.value = v.widgets })

const shown = computed(() => layout.value.filter(w => w.shown))
const wanted = computed(() => shown.value.map(w => w.id).filter(id => !OWN_DATA.includes(id)).sort().join(','))
const { data, status, refresh } = await useFetch('/api/dashboard', { query: computed(() => ({ w: wanted.value })) })
const widgets = computed(() => data.value?.widgets ?? {})
const today = computed(() => data.value?.today ?? new Date().toLocaleDateString('en-CA'))

// Worked out in the browser, which knows the person's own time of day.
const greeting = ref('Hello')
onMounted(() => {
  const hour = new Date().getHours()
  greeting.value = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
})
const firstName = computed(() => user.value?.name?.split(' ')[0] ?? '')
const dateLine = computed(() => new Date(`${today.value}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }))
const subtitle = computed(() => {
  const n = nudges.value.join(', ')
  return n ? `${dateLine.value}. ${n.charAt(0).toUpperCase()}${n.slice(1)}.` : `${dateLine.value}.`
})
const nudges = computed(() => {
  const w = widgets.value
  const out: string[] = []
  if (w.invoices?.overdueCount) out.push(`${w.invoices.overdueCount} ${w.invoices.overdueCount === 1 ? 'invoice is' : 'invoices are'} overdue`)
  if (w.bank?.waiting) out.push(`${w.bank.waiting} bank ${w.bank.waiting === 1 ? 'line is' : 'lines are'} waiting`)
  if (w.capture?.count) out.push(`${w.capture.count} captured time ${w.capture.count === 1 ? 'draft needs' : 'drafts need'} review`)
  return out
})

// ── Customizing ───────────────────────────────────────────────────────────
const editing = ref(false)
let saveTimer: ReturnType<typeof setTimeout> | undefined
function change(next: LayoutWidget[]) {
  layout.value = next
  clearTimeout(saveTimer)
  saveTimer = setTimeout(save, 400)
}
async function save() {
  try {
    await $fetch('/api/dashboard/layout', { method: 'PUT', body: { widgets: layout.value } })
  }
  catch {
    toast.add({ title: 'Your layout could not be saved', color: 'error' })
  }
}
onBeforeUnmount(() => {
  if (saveTimer) {
    clearTimeout(saveTimer)
    save()
  }
})

/** Moves a widget past the next shown one in that direction, so hidden widgets never swallow a click. */
function move(id: WidgetId, by: -1 | 1) {
  const list = [...layout.value]
  const i = list.findIndex(w => w.id === id)
  let j = i + by
  while (j >= 0 && j < list.length && !list[j]!.shown) j += by
  if (j < 0 || j >= list.length) return
  const [w] = list.splice(i, 1)
  list.splice(j, 0, w!)
  change(list)
}
const patch = (id: WidgetId, fn: (w: LayoutWidget) => LayoutWidget) => change(layout.value.map(w => w.id === id ? fn(w) : w))
const resize = (id: WidgetId) => patch(id, w => ({ ...w, size: (w.size % 3 + 1) as 1 | 2 | 3 }))
const setShown = (id: WidgetId, on: boolean) => patch(id, w => ({ ...w, shown: on }))
async function reset() {
  clearTimeout(saveTimer)
  saveTimer = undefined
  const res = await $fetch<DashboardLayout>('/api/dashboard/layout', { method: 'DELETE' })
  layout.value = res.widgets
}

const library = computed(() => (['Practice', 'Money'] as const)
  .map(group => ({ group, items: layout.value.filter(w => META[w.id].group === group) }))
  .filter(g => g.items.length))

const SPAN = { 1: 'lg:col-span-1', 2: 'lg:col-span-2', 3: 'lg:col-span-3' } as const
const firstShown = computed(() => shown.value[0]?.id)
const lastShown = computed(() => shown.value.at(-1)?.id)

const LINKS: Partial<Record<WidgetId, { to: string, label: string }>> = {
  timers: { to: '/time', label: 'Time and expenses' },
  unbilled: { to: '/billing', label: 'Billing' },
  capture: { to: '/time/capture', label: 'All drafts' },
  invoices: { to: '/billing?tab=invoices', label: 'Invoices' },
  aging: { to: '/reports?report=receivables', label: 'Aging report' },
  pl: { to: '/reports?report=profit-and-loss', label: 'Full report' },
  cash: { to: '/accounting?tab=bank', label: 'Bank' },
  bank: { to: '/accounting?tab=bank', label: 'Bank tab' },
  bills: { to: '/accounting?tab=bills', label: 'Bills' },
  trust: { to: '/trust', label: 'Trust' },
  hours: { to: '/time', label: 'Time' },
  matters: { to: '/matters', label: 'Matters' }
}
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Dashboard" />
    </template>

    <template #body>
      <div class="space-y-4 max-w-screen-2xl">
        <UAlert
          v-if="user && !user.totpEnabled"
          color="warning"
          variant="subtle"
          icon="i-lucide-shield-alert"
          title="Turn on two-step sign-in"
          description="Add an authenticator app to keep client and financial data safe."
          :actions="[{ label: 'Set up', to: '/settings/security' }]"
        />

        <div class="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 class="text-2xl font-bold">
              {{ greeting }}, {{ firstName }}
            </h1>
            <p class="text-muted">
              {{ subtitle }}
            </p>
          </div>
          <div class="flex gap-2">
            <UButton v-if="!editing" color="neutral" variant="outline" icon="i-lucide-refresh-cw" aria-label="Refresh" :loading="status === 'pending'" @click="refresh()" />
            <UButton v-if="!editing" icon="i-lucide-layout-grid" label="Customize" @click="editing = true" />
          </div>
        </div>

        <div v-if="editing" class="rounded-lg border border-primary/30 bg-primary/5 p-4 space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div class="font-semibold">
                Customize your dashboard
              </div>
              <div class="text-sm text-muted">
                Tick the widgets to show. On each widget, move it earlier or later, or change its width. Saved for you only.
              </div>
            </div>
            <div class="flex gap-2">
              <UButton color="neutral" variant="outline" label="Reset to default" @click="reset" />
              <UButton label="Done" @click="editing = false" />
            </div>
          </div>
          <div class="grid gap-4 sm:grid-cols-2">
            <div v-for="g in library" :key="g.group" class="space-y-1.5">
              <div class="text-sm font-semibold text-primary">
                {{ g.group }}
              </div>
              <label v-for="w in g.items" :key="w.id" class="flex items-center gap-3 rounded-md border border-default bg-default px-3 py-2 text-sm cursor-pointer">
                <UCheckbox :model-value="w.shown" @update:model-value="v => setShown(w.id, !!v)" />
                <span class="flex-1">{{ META[w.id].title }}</span>
                <span v-if="!w.shown" class="text-xs text-muted">Hidden</span>
              </label>
            </div>
          </div>
        </div>

        <p v-if="!shown.length" class="text-muted">
          No widgets are shown. Press Customize to choose some.
        </p>

        <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <DashboardCard
            v-for="w in shown"
            :key="w.id"
            :class="SPAN[w.size]"
            :title="META[w.id].title"
            :to="LINKS[w.id]?.to"
            :link-label="LINKS[w.id]?.label"
            :size="w.size"
            :editing="editing"
            :first="w.id === firstShown"
            :last="w.id === lastShown"
            @move="by => move(w.id, by)"
            @resize="resize(w.id)"
            @hide="setShown(w.id, false)"
          >
            <DashboardTimers v-if="w.id === 'timers'" />
            <DashboardTasks v-else-if="w.id === 'tasks'" />
            <template v-else-if="widgets[w.id]">
              <DashboardNumbers v-if="w.id === 'numbers'" :data="widgets.numbers!" />
              <DashboardUnbilled v-else-if="w.id === 'unbilled'" :data="widgets.unbilled!" />
              <DashboardCapture v-else-if="w.id === 'capture'" :data="widgets.capture!" :from="addDays(today, -30)" :to="today" />
              <DashboardInvoices v-else-if="w.id === 'invoices'" :data="widgets.invoices!" @changed="refresh()" />
              <DashboardAging v-else-if="w.id === 'aging'" :data="widgets.aging!" />
              <DashboardPl v-else-if="w.id === 'pl'" :data="widgets.pl!" />
              <DashboardCash v-else-if="w.id === 'cash'" :data="widgets.cash!" />
              <DashboardBank v-else-if="w.id === 'bank'" :data="widgets.bank!" />
              <DashboardBills v-else-if="w.id === 'bills'" :data="widgets.bills!" />
              <DashboardTrust v-else-if="w.id === 'trust'" :data="widgets.trust!" />
              <DashboardHours v-else-if="w.id === 'hours'" :data="widgets.hours!" />
              <DashboardMatters v-else-if="w.id === 'matters'" :data="widgets.matters!" />
            </template>
            <div v-else-if="status === 'pending'" class="space-y-2">
              <USkeleton v-for="i in 3" :key="i" class="h-5 w-full" />
            </div>
            <p v-else class="text-sm text-muted">
              This could not be loaded.
              <UButton size="xs" color="neutral" variant="ghost" label="Try again" @click="refresh()" />
            </p>
          </DashboardCard>
        </div>
      </div>
    </template>
  </UDashboardPanel>
</template>
