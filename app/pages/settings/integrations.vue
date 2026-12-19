<script setup lang="ts">
import type { IntegrationStatus } from '#shared/integrations'

definePageMeta({ area: 'settings' })

/**
 * Every outside service the app talks to, in one list with how each stands.
 * Choosing one opens its settings beside the list; the choice is kept in the
 * address (?i=plaid) so a link or a return from Clio lands on the right one.
 */
const route = useRoute()
const { data: statuses } = await useFetch<IntegrationStatus[]>('/api/integrations', { key: 'integrations', default: () => [] })

const GROUPS = [
  { title: 'Bank and books', items: [{ key: 'plaid', name: 'Bank feed', by: 'Plaid', icon: 'i-lucide-landmark' }] },
  { title: 'Getting paid', items: [{ key: 'confido', name: 'Online invoice payments', by: 'Confido', icon: 'i-lucide-credit-card' }] },
  { title: 'Paying vendors', items: [{ key: 'wise', name: 'International vendor payments', by: 'Wise', icon: 'i-lucide-globe' }, { key: 'bill', name: 'Vendor bill payments', by: 'BILL', icon: 'i-lucide-send' }] },
  { title: 'Capturing time', items: [{ key: 'google', name: 'Gmail and Calendar', by: 'Google', icon: 'i-lucide-mail-search' }] },
  { title: 'Client folders', items: [{ key: 'drive', name: 'Client and matter folders', by: 'Google Drive', icon: 'i-lucide-folder-tree' }] },
  { title: 'Notes and tasks', items: [{ key: 'notion', name: 'Notes and tasks', by: 'Notion', icon: 'i-lucide-notebook-pen' }] },
  { title: 'Claude', items: [{ key: 'anthropic', name: 'Receipt scanning and Ask your books', by: 'Claude', icon: 'i-lucide-sparkles' }] },
  { title: 'Moving from Clio', items: [{ key: 'clio', name: 'Clio import', by: 'Clio', icon: 'i-lucide-import' }] }
] as const
type Key = typeof GROUPS[number]['items'][number]['key']
const KEYS = GROUPS.flatMap(g => g.items.map(i => i.key)) as Key[]

const statusOf = (key: Key) => statuses.value?.find(s => s.key === key)
const STATE = {
  ok: { color: 'success', dot: 'bg-success' },
  test: { color: 'warning', dot: 'bg-warning' },
  attention: { color: 'error', dot: 'bg-error' },
  off: { color: 'neutral', dot: 'bg-(--ui-border-accented)' }
} as const

/** Opens what the address asks for; else the first one needing attention; else the first. */
const selected = computed<Key>(() => {
  const asked = String(route.query.i ?? (route.query.clio ? 'clio' : route.query.google ? 'google' : ''))
  if (KEYS.includes(asked as Key)) return asked as Key
  return (statuses.value?.find(s => s.state === 'attention')?.key ?? KEYS[0]!) as Key
})
const choose = (key: Key) => navigateTo({ query: { i: key } }, { replace: true })

const needs = computed(() => (statuses.value ?? []).filter(s => s.state === 'attention').length)
const working = computed(() => (statuses.value ?? []).filter(s => s.state === 'ok' || s.state === 'test').length)
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Integrations" />
    </template>
    <template #body>
      <div class="flex flex-col lg:flex-row gap-6 items-start">
        <nav class="w-full lg:w-80 shrink-0 lg:sticky lg:top-0 space-y-4" aria-label="Integrations">
          <p class="text-sm text-muted">
            {{ working }} of {{ KEYS.length }} working<template v-if="needs">
              · <span class="text-error font-medium">{{ needs }} {{ needs === 1 ? 'needs' : 'need' }} attention</span>
            </template>
          </p>
          <div v-for="g in GROUPS" :key="g.title" class="space-y-1">
            <h3 class="px-1 text-xs font-medium uppercase tracking-wide text-muted">
              {{ g.title }}
            </h3>
            <button
              v-for="item in g.items"
              :key="item.key"
              type="button"
              class="w-full rounded-lg border px-3 py-2.5 text-left transition-colors bg-default focus-visible:outline-2 focus-visible:outline-primary"
              :class="item.key === selected ? 'border-primary ring-1 ring-primary' : 'border-default hover:bg-elevated/50'"
              :aria-current="item.key === selected ? 'page' : undefined"
              @click="choose(item.key)"
            >
              <div class="flex items-center gap-2">
                <UIcon :name="item.icon" class="size-4 text-muted shrink-0" />
                <span class="font-medium text-highlighted flex-1 truncate">{{ item.name }}</span>
                <UBadge v-if="statusOf(item.key)" :color="STATE[statusOf(item.key)!.state].color" variant="subtle" size="sm" :label="statusOf(item.key)!.label" />
              </div>
              <div class="mt-1 flex items-start gap-2 text-xs text-muted">
                <span class="mt-1 size-1.5 rounded-full shrink-0" :class="STATE[statusOf(item.key)?.state ?? 'off'].dot" aria-hidden="true" />
                <span class="min-w-0"><span class="text-default">{{ item.by }}</span> · {{ statusOf(item.key)?.detail }}</span>
              </div>
            </button>
          </div>
        </nav>

        <div class="w-full min-w-0 flex-1">
          <PlaidCard v-if="selected === 'plaid'" />
          <ConfidoCard v-else-if="selected === 'confido'" />
          <WiseCard v-else-if="selected === 'wise'" />
          <BillComCard v-else-if="selected === 'bill'" />
          <GoogleCard v-else-if="selected === 'google'" />
          <DriveCard v-else-if="selected === 'drive'" />
          <NotionCard v-else-if="selected === 'notion'" />
          <ScannerCard v-else-if="selected === 'anthropic'" />
          <ClioCard v-else-if="selected === 'clio'" />
        </div>
      </div>
    </template>
  </UDashboardPanel>
</template>
