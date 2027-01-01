<script setup lang="ts">
import { driveFolderUrl } from '#shared/drive'
import { MATTER_ROLES, RATE_SOURCES, formatCents, parseDollars } from '#shared/practice'
import type { MatterForm } from '~/components/MatterFields.vue'

definePageMeta({ area: 'practice' })

type Role = typeof MATTER_ROLES[number]

const route = useRoute()
const toast = useToast()
const { data, refresh, error } = await useFetch(() => `/api/matters/${route.params.id}`)
if (error.value) throw createError({ statusCode: 404, statusMessage: 'Matter not found', fatal: true })
const { data: options, refresh: refreshOptions } = await useFetch('/api/practice/options')
const { data: overview, refresh: refreshOverview } = await useFetch(() => `/api/matters/${route.params.id}/overview`)

// Sections of the page; the address keeps the one in view so a link can open on it.
const TABS = [
  { label: 'Overview', value: 'overview', icon: 'i-lucide-layout-dashboard' },
  { label: 'Time and expenses', value: 'time', icon: 'i-lucide-clock' },
  { label: 'Invoices', value: 'invoices', icon: 'i-lucide-file-text' },
  { label: 'Trust', value: 'trust', icon: 'i-lucide-landmark' },
  { label: 'Tasks', value: 'tasks', icon: 'i-lucide-list-checks' },
  { label: 'Notes', value: 'notes', icon: 'i-lucide-sticky-note' },
  { label: 'Timeline', value: 'timeline', icon: 'i-lucide-history' }
]
type Tab = 'overview' | 'time' | 'invoices' | 'trust' | 'tasks' | 'notes' | 'timeline'
const isTab = (v: unknown): v is Tab => TABS.some(t => t.value === v)
const tab = ref<Tab>(isTab(route.query.tab) ? route.query.tab : route.hash === '#trust' ? 'trust' : 'overview')
const router = useRouter()
watch(tab, (t) => {
  router.replace({ query: { ...route.query, tab: t === 'overview' ? undefined : t }, hash: '' })
  if (t === 'overview') refreshOverview()
})
const open = (t: string) => { if (isTab(t)) tab.value = t }

// Anything recorded elsewhere on the page changes the figures.
const recent = ref<{ refresh: () => void } | null>(null)
async function changed() {
  await refreshOverview()
  recent.value?.refresh()
}
const timeChanged = useState('time-changed', () => 0)
watch(timeChanged, changed)

const matter = computed(() => data.value!.matter)
const money = computed(() => overview.value!.money)
const BILLING = { hourly: 'Hourly', flat_fee: 'Flat fee', mixed: 'Mixed' }
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

async function patch(body: Record<string, unknown>, done: string) {
  try {
    await $fetch(`/api/matters/${matter.value.id}`, { method: 'PATCH', body })
    await refresh()
    toast.add({ title: done, color: 'success' })
    return true
  }
  catch (e: any) {
    toast.add({ title: e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save', color: 'error' })
    return false
  }
}

const statusMenu = computed(() => [(options.value?.statuses ?? []).map(s => ({
  label: s.name,
  type: 'checkbox' as const,
  checked: s.id === matter.value.statusId,
  onSelect: () => { if (s.id !== matter.value.statusId) patch({ statusId: s.id }, `Status changed to ${s.name}`) }
}))])

// Edit dialog
const editing = ref(false)
const form = ref<MatterForm>(null!)
const saving = ref(false)
function startEdit() {
  const m = matter.value
  form.value = {
    title: m.title,
    statusId: m.statusId,
    practiceArea: m.practiceArea ?? undefined,
    description: m.description ?? '',
    clientReference: m.clientReference ?? '',
    billingMode: m.billingMode,
    hourlyRate: m.hourlyRateCents == null ? '' : (m.hourlyRateCents / 100).toFixed(2),
    flatFee: m.flatFeeCents == null ? '' : (m.flatFeeCents / 100).toFixed(2),
    openedOn: m.openedOn,
    tagIds: data.value!.tags.map(t => t.id)
  }
  editing.value = true
}
async function saveEdit() {
  saving.value = true
  const f = form.value
  const ok = await patch({
    title: f.title,
    statusId: f.statusId,
    practiceArea: f.practiceArea ?? null,
    description: f.description,
    clientReference: f.clientReference,
    billingMode: f.billingMode,
    hourlyRateCents: f.billingMode === 'flat_fee' ? null : parseDollars(f.hourlyRate),
    flatFeeCents: f.billingMode === 'hourly' ? null : parseDollars(f.flatFee),
    openedOn: f.openedOn,
    tagIds: f.tagIds
  }, 'Matter saved')
  saving.value = false
  if (ok) {
    editing.value = false
    await refreshOptions()
  }
}

// Parties
const currentParties = computed(() => data.value!.parties.map(p => ({ contactId: p.contactId, role: p.role as Role })))
const addingParty = ref(false)
const newParty = reactive<{ contactId: string | undefined, role: Role }>({ contactId: undefined, role: 'Opposing party' })
const { data: contactData, execute: loadContacts } = useFetch('/api/contacts', { query: { limit: 5000 }, immediate: false })
const contactItems = computed(() => (contactData.value?.rows ?? []).filter(c => c.id !== matter.value.clientId).map(c => ({ id: c.id, displayName: c.displayName })))
async function openAddParty() {
  newParty.contactId = undefined
  addingParty.value = true
  await loadContacts()
}
async function addParty() {
  if (!newParty.contactId) return
  if (await patch({ parties: [...currentParties.value, { contactId: newParty.contactId, role: newParty.role }] }, 'Party added')) {
    addingParty.value = false
  }
}
function removeParty(p: { contactId: string, role: string }) {
  return patch({ parties: currentParties.value.filter(x => !(x.contactId === p.contactId && x.role === p.role)) }, 'Party removed')
}

// Quick actions in the header
const { startFor } = useTimers()
const startTimer = () => startFor(matter.value.id)
const adding = ref<'time' | 'expense' | null>(null)
const addTimeOpen = computed({ get: () => adding.value === 'time', set: (v) => { if (!v) adding.value = null } })
const addCostOpen = computed({ get: () => adding.value === 'expense', set: (v) => { if (!v) adding.value = null } })
const panelKey = ref(0)
async function added() {
  adding.value = null
  panelKey.value++
  await changed()
}

// Tasks and notes live in Notion; they are read once the page is up.
const { notion, loading: notionLoading, reloading: notionReloading, reload: reloadNotion } = useMatterNotion(() => String(route.params.id))
const notionOk = computed(() => !notionLoading.value && notion.value?.state === 'ok')
const openNotion = () => { if (notion.value?.pageUrl) window.open(notion.value.pageUrl, '_blank', 'noopener') }
const readAt = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })

const startingInvoice = ref(false)
async function startInvoice() {
  startingInvoice.value = true
  try {
    const inv = await $fetch('/api/invoices', { method: 'POST', body: { matterId: matter.value.id } })
    await navigateTo(`/billing/${inv.id}`)
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not start the invoice', color: 'error' })
    await refreshOverview()
  }
  finally {
    startingInvoice.value = false
  }
}

/** How long the matter has been (or was) open, in plain words. */
const age = computed(() => {
  const from = new Date(`${matter.value.openedOn}T00:00:00Z`).getTime()
  const to = matter.value.closedOn ? new Date(`${matter.value.closedOn}T00:00:00Z`).getTime() : Date.now()
  const days = Math.max(0, Math.floor((to - from) / 86400000))
  if (days < 31) return days === 1 ? '1 day' : `${days} days`
  const months = Math.floor(days / 30.44)
  if (months < 12) return months === 1 ? '1 month' : `${months} months`
  const years = Math.floor(months / 12)
  const rest = months % 12
  return `${years === 1 ? '1 year' : `${years} years`}${rest ? `, ${rest === 1 ? '1 month' : `${rest} months`}` : ''}`
})
const showConflict = ref(false)
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar :title="matter.title">
        <template #leading>
          <UButton icon="i-lucide-arrow-left" color="neutral" variant="ghost" to="/matters" aria-label="Back to matters" />
        </template>
        <template #trailing>
          <span class="font-mono text-sm text-muted" title="Matter number">#{{ matter.number }}</span>
          <UDropdownMenu :items="statusMenu">
            <UButton :color="(data!.status.color as any)" variant="subtle" size="xs" :label="data!.status.name" trailing-icon="i-lucide-chevron-down" />
          </UDropdownMenu>
        </template>
        <template #right>
          <UButton v-if="matter.driveFolderId" color="neutral" variant="outline" icon="i-lucide-folder-open" label="Drive" trailing-icon="i-lucide-external-link" :to="driveFolderUrl(matter.driveFolderId)" target="_blank" class="hidden md:inline-flex" title="Open this matter's folder in Google Drive" />
          <UButton color="neutral" variant="outline" icon="i-lucide-timer" label="Start timer" class="hidden md:inline-flex" @click="startTimer" />
          <UDropdownMenu
            :items="[[
              { label: 'Time', icon: 'i-lucide-clock', onSelect: () => adding = 'time' },
              { label: 'Expense', icon: 'i-lucide-receipt', onSelect: () => adding = 'expense' },
              { label: 'Note in Notion', icon: 'i-lucide-sticky-note', disabled: !notion?.pageUrl, onSelect: openNotion },
              { label: 'Person', icon: 'i-lucide-user-plus', onSelect: openAddParty }
            ], [
              { label: 'Start timer', icon: 'i-lucide-timer', onSelect: startTimer },
              { label: money.drafts.latestId ? 'Open draft invoice' : 'Start invoice', icon: 'i-lucide-file-plus', disabled: !money.drafts.latestId && !money.unbilled.totalCents, onSelect: () => money.drafts.latestId ? navigateTo(`/billing/${money.drafts.latestId}`) : startInvoice() }
            ]]"
          >
            <UButton icon="i-lucide-plus" label="Add" trailing-icon="i-lucide-chevron-down" />
          </UDropdownMenu>
          <UButton color="neutral" variant="outline" icon="i-lucide-pencil" label="Edit" @click="startEdit" />
        </template>
      </AppNavbar>
      <UDashboardToolbar>
        <template #left>
          <UTabs v-model="tab" :items="TABS" :content="false" variant="link" size="sm" class="-mb-px" />
        </template>
        <template #right>
          <span class="hidden lg:inline text-sm text-muted truncate">
            <NuxtLink :to="`/contacts/${data!.client.id}`" class="text-highlighted font-medium hover:underline">{{ data!.client.displayName }}</NuxtLink>
            <span v-if="matter.practiceArea"> · {{ matter.practiceArea }}</span>
          </span>
        </template>
      </UDashboardToolbar>
    </template>

    <template #body>
      <div v-show="tab === 'overview'" class="space-y-6">
        <MatterMoney :money="money" :billing-mode="matter.billingMode" :starting="startingInvoice" @invoice="startInvoice" @open="open" />

        <div class="grid gap-6 lg:grid-cols-3">
          <div class="lg:col-span-2 space-y-6">
            <UCard>
              <template #header>
                <div class="flex items-center justify-between gap-3">
                  <h2 class="font-semibold">
                    Recent activity
                  </h2>
                  <UButton color="neutral" variant="ghost" size="xs" label="Timeline" trailing-icon="i-lucide-arrow-right" @click="tab = 'timeline'" />
                </div>
              </template>
              <MatterActivity ref="recent" :matter-id="matter.id" compact @all="tab = 'timeline'" />
            </UCard>

            <UCard>
              <template #header>
                <div class="flex items-center justify-between gap-3">
                  <h2 class="font-semibold">
                    Open tasks
                    <span v-if="notionOk && notion!.tasks.length" class="ml-1 text-muted font-normal tabular-nums">{{ notion!.tasks.length }}</span>
                  </h2>
                  <UButton color="neutral" variant="ghost" size="xs" label="Tasks" trailing-icon="i-lucide-arrow-right" @click="tab = 'tasks'" />
                </div>
              </template>
              <NotionState :notion="notion" :loading="notionLoading" :matter-number="matter.number" @created="reloadNotion" />
              <NotionTasks v-if="notionOk" :tasks="notion!.tasks" compact @all="tab = 'tasks'" />
            </UCard>

            <UCard>
              <template #header>
                <div class="flex items-center justify-between gap-3">
                  <h2 class="font-semibold">
                    Notes
                  </h2>
                  <UButton v-if="notion?.pageUrl" color="neutral" variant="ghost" size="xs" label="Open in Notion" trailing-icon="i-lucide-external-link" :to="notion.pageUrl" target="_blank" />
                </div>
              </template>
              <NotionState v-if="notionLoading || !notionOk" :notion="notion" :loading="notionLoading" :matter-number="matter.number" @created="reloadNotion" />
              <template v-if="notionOk">
                <NotionNotes v-if="notion!.pageUrl" :notes="notion!.notes" compact @all="tab = 'notes'" />
                <div v-else class="text-sm text-muted py-2 flex flex-wrap items-center gap-3">
                  <span>This matter has no Client Hub page yet.</span>
                  <NotionCreate :matter-id="matter.id" label="Add its page" @done="reloadNotion" />
                </div>
              </template>
            </UCard>
          </div>

          <div class="space-y-6">
            <UCard>
              <template #header>
                <h2 class="font-semibold">
                  Details
                </h2>
              </template>
              <dl class="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
                <div class="col-span-2">
                  <dt class="text-muted">
                    Client
                  </dt>
                  <dd>
                    <ULink :to="`/contacts/${data!.client.id}`" class="text-primary font-medium">
                      {{ data!.client.displayName }}
                    </ULink>
                  </dd>
                </div>
                <div>
                  <dt class="text-muted">
                    Practice area
                  </dt>
                  <dd>{{ matter.practiceArea || 'Not set' }}</dd>
                </div>
                <div>
                  <dt class="text-muted">
                    Responsible attorney
                  </dt>
                  <dd>{{ data!.responsible || 'Not set' }}</dd>
                </div>
                <div class="col-span-2">
                  <dt class="text-muted">
                    Billing
                  </dt>
                  <dd>
                    {{ BILLING[matter.billingMode] }}
                    <span v-if="matter.flatFeeCents != null"> · {{ formatCents(matter.flatFeeCents) }} flat</span>
                    <span v-if="data!.rate.cents != null"> · {{ formatCents(data!.rate.cents) }} per hour <span class="text-muted">({{ RATE_SOURCES[data!.rate.from!] }})</span></span>
                    <span v-else-if="matter.billingMode !== 'flat_fee'" class="text-warning"> · No hourly rate set</span>
                  </dd>
                </div>
                <div v-if="data!.templateName" class="col-span-2">
                  <dt class="text-muted">
                    Package
                  </dt>
                  <dd>{{ data!.templateName }}</dd>
                </div>
                <div>
                  <dt class="text-muted">
                    Opened
                  </dt>
                  <dd>{{ date.format(new Date(matter.openedOn)) }}</dd>
                </div>
                <div>
                  <dt class="text-muted">
                    {{ matter.closedOn ? 'Closed' : 'Open for' }}
                  </dt>
                  <dd>{{ matter.closedOn ? `${date.format(new Date(matter.closedOn))} (after ${age})` : age }}</dd>
                </div>
                <div>
                  <dt class="text-muted">
                    Last time recorded
                  </dt>
                  <dd>{{ money.time.lastWorked ? date.format(new Date(money.time.lastWorked)) : 'None yet' }}</dd>
                </div>
                <div>
                  <dt class="text-muted">
                    Last invoiced
                  </dt>
                  <dd>{{ money.billed.lastInvoiced ? date.format(new Date(money.billed.lastInvoiced)) : 'Not yet' }}</dd>
                </div>
                <div class="col-span-2">
                  <dt class="text-muted">
                    Client reference
                  </dt>
                  <dd>{{ matter.clientReference || 'None' }}</dd>
                </div>
                <div class="col-span-2">
                  <dt class="text-muted">
                    Tags
                  </dt>
                  <dd class="flex flex-wrap gap-1.5 mt-0.5">
                    <UBadge v-for="t in data!.tags" :key="t.id" :color="(t.color as any)" variant="subtle" :label="t.name" />
                    <span v-if="!data!.tags.length">None</span>
                  </dd>
                </div>
                <div v-if="matter.description" class="col-span-2">
                  <dt class="text-muted">
                    Description
                  </dt>
                  <dd class="whitespace-pre-line">
                    {{ matter.description }}
                  </dd>
                </div>
              </dl>
            </UCard>

            <UCard :ui="{ body: 'p-0 sm:p-0' }">
              <template #header>
                <div class="flex items-center justify-between gap-3">
                  <h2 class="font-semibold">
                    People
                  </h2>
                  <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-plus" label="Add" @click="openAddParty" />
                </div>
              </template>
              <ul class="divide-y divide-default">
                <li class="px-4 py-3">
                  <div class="flex items-center gap-2">
                    <NuxtLink :to="`/contacts/${data!.client.id}`" class="font-medium text-highlighted hover:underline truncate">
                      {{ data!.client.displayName }}
                    </NuxtLink>
                    <UBadge color="primary" variant="subtle" size="sm" label="Client" />
                  </div>
                  <div v-if="data!.client.email || data!.client.phone" class="text-sm text-muted flex flex-wrap gap-x-3">
                    <a v-if="data!.client.email" :href="`mailto:${data!.client.email}`" class="hover:underline truncate">{{ data!.client.email }}</a>
                    <a v-if="data!.client.phone" :href="`tel:${data!.client.phone}`" class="hover:underline">{{ data!.client.phone }}</a>
                  </div>
                </li>
                <li v-for="p in data!.parties" :key="p.contactId + p.role" class="px-4 py-3 flex items-start gap-2">
                  <div class="flex-1 min-w-0">
                    <div class="flex items-center gap-2">
                      <NuxtLink :to="`/contacts/${p.contactId}`" class="font-medium text-highlighted hover:underline truncate">
                        {{ p.displayName }}
                      </NuxtLink>
                      <UBadge color="neutral" variant="subtle" size="sm" :label="p.role" />
                    </div>
                    <div v-if="p.email || p.phone" class="text-sm text-muted flex flex-wrap gap-x-3">
                      <a v-if="p.email" :href="`mailto:${p.email}`" class="hover:underline truncate">{{ p.email }}</a>
                      <a v-if="p.phone" :href="`tel:${p.phone}`" class="hover:underline">{{ p.phone }}</a>
                    </div>
                  </div>
                  <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-x" :aria-label="`Remove ${p.displayName}`" @click="removeParty(p)" />
                </li>
              </ul>
            </UCard>

            <UCard>
              <template #header>
                <div class="flex items-center justify-between gap-3">
                  <h2 class="font-semibold">
                    Conflict check
                  </h2>
                  <UBadge
                    v-if="data!.conflict"
                    :color="data!.conflict.matchCount ? 'warning' : 'success'"
                    variant="subtle"
                    :label="data!.conflict.matchCount ? `${data!.conflict.matchCount} reviewed` : 'Clear'"
                  />
                </div>
              </template>
              <div v-if="data!.conflict" class="space-y-3">
                <p class="text-sm text-muted">
                  Run when the matter opened, {{ dateTime.format(new Date(data!.conflict.at)) }}.
                </p>
                <p v-if="data!.conflict.notes" class="text-sm whitespace-pre-line">
                  <span class="text-muted">Notes: </span>{{ data!.conflict.notes }}
                </p>
                <UButton color="neutral" variant="link" class="px-0" :label="showConflict ? 'Hide what was searched' : 'Show what was searched'" @click="showConflict = !showConflict" />
                <ConflictResults v-if="showConflict" :results="(data!.conflict.results as any)" />
              </div>
              <p v-else class="text-sm text-muted">
                No conflict check is recorded for this matter.
              </p>
            </UCard>

            <UCard v-if="overview!.otherMatters.length" :ui="{ body: 'p-0 sm:p-0' }">
              <template #header>
                <h2 class="font-semibold">
                  Other matters for this client
                </h2>
              </template>
              <ul class="divide-y divide-default max-h-80 overflow-y-auto">
                <li v-for="o in overview!.otherMatters" :key="o.id">
                  <NuxtLink :to="`/matters/${o.id}`" class="flex items-center gap-2 px-4 py-2.5 hover:bg-elevated/50">
                    <span class="flex-1 min-w-0 truncate text-sm" :class="o.closed ? 'text-muted' : 'text-highlighted'">{{ o.title }}</span>
                    <UBadge :color="(o.statusColor as any)" variant="subtle" size="sm" :label="o.statusName" />
                  </NuxtLink>
                </li>
              </ul>
            </UCard>
          </div>
        </div>
      </div>

      <TimeExpensePanel v-if="tab === 'time'" :key="panelKey" :matter-id="matter.id" @changed="changed" />

      <div v-else-if="tab === 'invoices'" class="space-y-4">
        <div class="flex flex-wrap items-center gap-3">
          <p class="text-sm text-muted flex-1">
            <span class="font-medium text-highlighted tabular-nums">{{ formatCents(money.unbilled.totalCents) }}</span> is ready to bill and
            <span class="font-medium text-highlighted tabular-nums">{{ formatCents(money.outstanding.cents) }}</span> is owed on this matter.
          </p>
          <UButton v-if="money.drafts.latestId" color="neutral" variant="outline" label="Open draft" :to="`/billing/${money.drafts.latestId}`" />
          <UButton v-else icon="i-lucide-file-plus" label="Start invoice" :disabled="!money.unbilled.totalCents" :loading="startingInvoice" @click="startInvoice" />
        </div>
        <MatterInvoices :matter-id="matter.id" />
        <InvoiceRecipients :matter-id="matter.id" class="max-w-3xl" />
      </div>

      <TrustLedger v-else-if="tab === 'trust'" :matter-id="matter.id" @changed="changed" />

      <div v-else-if="tab === 'tasks' || tab === 'notes'" class="max-w-3xl space-y-3">
        <div class="flex flex-wrap items-center gap-2">
          <p class="text-sm text-muted flex-1">
            <template v-if="notionOk">
              <template v-if="tab === 'tasks'">
                Open tasks tagged <span class="text-highlighted font-medium">{{ notion!.tag }}</span> in ASJTasks.
              </template>
              <template v-else>
                Notes on the Client Hub page<span v-if="notion!.notionName"> for <span class="text-highlighted font-medium">{{ notion!.notionName }}</span></span>.
              </template>
              Read from Notion at {{ readAt.format(new Date(notion!.readAt)) }}.
            </template>
          </p>
          <UButton color="neutral" variant="ghost" size="sm" icon="i-lucide-refresh-cw" label="Refresh" :loading="notionReloading" @click="reloadNotion" />
          <UButton v-if="notion?.pageUrl" color="neutral" variant="outline" size="sm" :icon="tab === 'notes' ? 'i-lucide-plus' : undefined" :label="tab === 'notes' ? 'Write a note in Notion' : 'Open page in Notion'" trailing-icon="i-lucide-external-link" :to="notion.pageUrl" target="_blank" />
        </div>
        <NotionState :notion="notion" :loading="notionLoading" :matter-number="matter.number" @created="reloadNotion" />
        <UCard v-if="notionOk">
          <NotionTasks v-if="tab === 'tasks'" :tasks="notion!.tasks" />
          <NotionNotes v-else-if="notion!.pageUrl" :notes="notion!.notes" />
          <div v-else class="text-sm text-muted flex flex-wrap items-center gap-3">
            <span>This matter has no Client Hub page yet.</span>
            <NotionCreate :matter-id="matter.id" label="Add its page" @done="reloadNotion" />
            <ULink :to="{ path: '/settings/notion', query: { q: matter.number } }" class="text-primary">
              Choose a page
            </ULink>
          </div>
        </UCard>
      </div>

      <MatterActivity v-else-if="tab === 'timeline'" :matter-id="matter.id" class="max-w-3xl" />

      <UModal v-model:open="addTimeOpen" title="Add time" description="Time is billed at the matter's hourly rate.">
        <template #body>
          <TimeEntryForm v-if="adding === 'time'" :entry="null" :matter-id="matter.id" @saved="added" @cancel="adding = null" />
        </template>
      </UModal>
      <ExpenseModal v-model:open="addCostOpen" :bill-id="null" :matter-id="matter.id" start="client" @done="added" />

      <UModal v-model:open="editing" title="Edit matter" :description="matter.number" :ui="{ content: 'sm:max-w-2xl' }">
        <template #body>
          <form class="space-y-4" @submit.prevent="saveEdit">
            <MatterFields v-model="form" :statuses="options?.statuses ?? []" :tags="options?.tags ?? []" :client-id="matter.clientId" />
            <div class="flex justify-end gap-2">
              <UButton color="neutral" variant="ghost" label="Cancel" @click="editing = false" />
              <UButton type="submit" label="Save changes" :loading="saving" />
            </div>
          </form>
        </template>
      </UModal>

      <UModal v-model:open="addingParty" title="Add a person to this matter" description="Choose a contact and their role.">
        <template #body>
          <form class="space-y-4" @submit.prevent="addParty">
            <UFormField label="Contact">
              <PickOrAdd v-model="newParty.contactId" kind="contact" :items="contactItems" label-key="displayName" placeholder="Search your contacts" class="w-full" />
            </UFormField>
            <UFormField label="Role">
              <USelect v-model="newParty.role" :items="[...MATTER_ROLES]" class="w-full" />
            </UFormField>
            <div class="flex justify-end gap-2">
              <UButton color="neutral" variant="ghost" label="Cancel" @click="addingParty = false" />
              <UButton type="submit" label="Add" :disabled="!newParty.contactId" />
            </div>
          </form>
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
