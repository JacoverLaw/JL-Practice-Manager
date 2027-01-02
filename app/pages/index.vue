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

const { data: saved, error: layoutError, refresh: reloadLayout } = await useFetch<DashboardLayout>('/api/dashboard/layout')
const layout = ref<LayoutWidget[]>(saved.value?.widgets ?? [])
watch(saved, v => { if (v) layout.value = v.widgets })

const shown = computed(() => layout.value.filter(w => w.shown))
const wanted = computed(() => shown.value.map(w => w.id).filter(id => !OWN_DATA.includes(id)).sort().join(','))
// Lazy, so the page and its cards appear at once and fill in.
const { data, status, error, refresh } = await useFetch('/api/dashboard', { query: computed(() => ({ w: wanted.value })), lazy: true })
const widgets = computed(() => data.value?.widgets ?? {})
const today = computed(() => data.value?.today ?? new Date().toLocaleDateString('en-CA'))

const captureLink = computed(() => `/time/capture?from=${addDays(today.value, -30)}&to=${today.value}`)

// Worked out in the browser, which knows the person's own time of day.
const greeting = ref('Hello')
onMounted(() => {
  const hour = new Date().getHours()
  greeting.value = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
})
const firstName = computed(() => user.value?.name?.split(' ')[0] ?? '')
const dateLine = computed(() => new Date(`${today.value}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }))
/** What is waiting, each with a link to where it is dealt with. */
const nudges = computed(() => {
  const w = widgets.value
  const out: { text: string, to: string }[] = []
  if (w.invoices?.overdueCount) out.push({ text: `${w.invoices.overdueCount} ${w.invoices.overdueCount === 1 ? 'invoice' : 'invoices'} overdue`, to: '/billing?tab=reminders' })
  if (w.bank?.waiting) out.push({ text: `${w.bank.waiting} bank ${w.bank.waiting === 1 ? 'line' : 'lines'} to review`, to: '/accounting?tab=bank' })
  if (w.capture?.count) out.push({ text: `${w.capture.count} captured time ${w.capture.count === 1 ? 'draft' : 'drafts'} to review`, to: captureLink.value })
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

// Columns follow the room the cards have, not the window, as the sidebar can be
// folded or resized. Two columns fill gaps with the next card that fits.
const SPAN = { 1: '', 2: '@2xl:col-span-2', 3: '@2xl:col-span-2 @5xl:col-span-3' } as const
const firstShown = computed(() => shown.value[0]?.id)
const lastShown = computed(() => shown.value.at(-1)?.id)

/** Each card's one button. `action` marks work that is waiting there. */
const links = computed<Partial<Record<WidgetId, { to: string, label: string, action?: boolean }>>>(() => {
  const w = widgets.value
  return {
    timers: { to: '/time', label: 'Time and expenses' },
    unbilled: w.unbilled?.matters.length ? { to: '/billing', label: 'Make invoices', action: true } : { to: '/billing', label: 'Billing' },
    capture: w.capture?.count ? { to: captureLink.value, label: 'Review drafts', action: true } : { to: captureLink.value, label: 'Open capture' },
    invoices: { to: '/billing?tab=invoices', label: 'Invoices' },
    aging: { to: '/reports?report=receivables', label: 'Aging report' },
    pl: { to: '/reports?report=profit-and-loss', label: 'Full report' },
    cash: { to: '/accounting?tab=bank', label: 'Bank' },
    bank: w.bank?.waiting ? { to: '/accounting?tab=bank', label: 'Review', action: true } : { to: '/accounting?tab=bank', label: 'Bank tab' },
    bills: { to: '/accounting?tab=bills', label: 'Bills' },
    trust: { to: '/trust', label: 'Trust' },
    hours: { to: '/time', label: 'Time' },
    matters: { to: '/matters', label: 'Matters' }
  }
})
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Dashboard" />
    </template>

    <template #body>
      <div class="space-y-4 max-w-[100rem]">
        <UAlert
          v-if="user && !user.totpEnabled"
          color="warning"
          variant="subtle"
          icon="i-lucide-shield-alert"
          orientation="horizontal"
          title="Turn on two-step sign-in"
          description="Add an authenticator app to keep client and financial data safe."
          :actions="[{ label: 'Set up', to: '/settings/security', color: 'neutral', variant: 'outline' }]"
        />

        <div>
          <div class="flex items-center justify-between gap-3">
            <p class="text-2xl font-semibold text-highlighted">
              {{ greeting }}, {{ firstName }}
            </p>
            <div v-if="!editing" class="flex gap-2">
              <UButton color="neutral" variant="outline" icon="i-lucide-refresh-cw" aria-label="Refresh" :loading="status === 'pending'" @click="refresh()" />
              <UButton color="neutral" variant="outline" icon="i-lucide-layout-grid" aria-label="Customize" @click="editing = true">
                <span class="hidden sm:inline">Customize</span>
              </UButton>
            </div>
          </div>
          <p class="mt-1 text-sm text-muted flex flex-wrap gap-x-4 gap-y-1">
            <span>{{ dateLine }}</span>
            <NuxtLink v-for="n in nudges" :key="n.to" :to="n.to" class="text-default underline decoration-(--ui-border-accented) underline-offset-4 hover:text-primary hover:decoration-current">{{ n.text }}</NuxtLink>
          </p>
        </div>

        <UAlert
          v-if="layoutError || error"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          orientation="horizontal"
          :title="layoutError ? 'Your dashboard could not be loaded' : 'The figures could not be loaded'"
          :actions="[{ label: 'Try again', color: 'neutral', variant: 'outline', onClick: () => layoutError ? reloadLayout() : refresh() }]"
        />

        <div v-if="editing" class="rounded-lg border border-default bg-default p-4 space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 class="text-sm font-semibold text-highlighted">
                Customize your dashboard
              </h2>
              <p class="text-sm text-muted">
                Tick the widgets to show. On each widget, move it earlier or later, or change its width. Saved for you only.
              </p>
            </div>
            <div class="flex gap-2">
              <UButton color="neutral" variant="outline" label="Reset to default" @click="reset" />
              <UButton label="Done" @click="editing = false" />
            </div>
          </div>
          <div class="grid gap-x-8 gap-y-4 sm:grid-cols-2">
            <fieldset v-for="g in library" :key="g.group">
              <legend class="text-xs font-medium text-muted mb-2">
                {{ g.group }}
              </legend>
              <div class="grid gap-x-4 xl:grid-cols-2">
                <UCheckbox v-for="w in g.items" :key="w.id" :model-value="w.shown" :label="META[w.id].title" class="py-1.5" @update:model-value="v => setShown(w.id, !!v)" />
              </div>
            </fieldset>
          </div>
        </div>

        <p v-if="!shown.length && !layoutError" class="text-muted">
          No widgets are shown. Press Customize to choose some.
        </p>

        <div class="@container">
          <div class="grid grid-cols-1 gap-4 @2xl:grid-cols-2 @2xl:grid-flow-dense @5xl:grid-cols-3 @5xl:grid-flow-row">
            <DashboardCard
              v-for="w in shown"
              :key="w.id"
              :class="SPAN[w.size]"
              :title="META[w.id].title"
              :to="links[w.id]?.to"
              :link-label="links[w.id]?.label"
              :action="links[w.id]?.action"
              :untitled="w.id === 'numbers'"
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
                <DashboardCapture v-else-if="w.id === 'capture'" :data="widgets.capture!" />
                <DashboardInvoices v-else-if="w.id === 'invoices'" :data="widgets.invoices!" @changed="refresh()" />
                <DashboardAging v-else-if="w.id === 'aging'" :data="widgets.aging!" />
                <DashboardPl v-else-if="w.id === 'pl'" :data="widgets.pl!" />
                <DashboardCash v-else-if="w.id === 'cash'" :data="widgets.cash!" />
                <DashboardBank v-else-if="w.id === 'bank'" :data="widgets.bank!" />
                <DashboardBills v-else-if="w.id === 'bills'" :data="widgets.bills!" />
                <DashboardTrust v-else-if="w.id === 'trust'" :data="widgets.trust!" />
                <DashboardHours v-else-if="w.id === 'hours'" :data="widgets.hours!" :today="today" />
                <DashboardMatters v-else-if="w.id === 'matters'" :data="widgets.matters!" />
              </template>
              <div v-else-if="status === 'pending' || status === 'idle'" class="space-y-3" aria-busy="true">
                <USkeleton class="h-8 w-32" />
                <USkeleton v-for="i in 2" :key="i" class="h-4 w-full" />
              </div>
              <p v-else class="text-sm text-muted">
                Not loaded.
              </p>
            </DashboardCard>
          </div>
        </div>
      </div>
    </template>
  </UDashboardPanel>
</template>
