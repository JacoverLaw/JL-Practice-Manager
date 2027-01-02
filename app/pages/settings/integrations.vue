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

const ITEMS = [
  { key: 'plaid', name: 'Bank feed', by: 'Plaid', icon: 'i-lucide-landmark' },
  { key: 'confido', name: 'Online invoice payments', by: 'Confido', icon: 'i-lucide-credit-card' },
  { key: 'wise', name: 'International vendor payments', by: 'Wise', icon: 'i-lucide-globe' },
  { key: 'bill', name: 'Vendor bill payments', by: 'BILL', icon: 'i-lucide-send' },
  { key: 'google', name: 'Gmail and Calendar', by: 'Google', icon: 'i-lucide-mail-search' },
  { key: 'drive', name: 'Client and matter folders', by: 'Google Drive', icon: 'i-lucide-folder-tree' },
  { key: 'notion', name: 'Notes and tasks', by: 'Notion', icon: 'i-lucide-notebook-pen' },
  { key: 'anthropic', name: 'Receipt scanning and Ask your books', by: 'Claude', icon: 'i-lucide-sparkles' },
  { key: 'clio', name: 'Clio import', by: 'Clio', icon: 'i-lucide-import' }
] as const
type Key = typeof ITEMS[number]['key']
const KEYS = ITEMS.map(i => i.key) as Key[]

const statusOf = (key: Key) => statuses.value?.find(s => s.key === key)
const STATE = { ok: 'success', test: 'warning', attention: 'error', off: 'neutral' } as const

/** Opens what the address asks for; else the first one needing attention; else the first. */
const selected = computed<Key>(() => {
  const asked = String(route.query.i ?? (route.query.clio ? 'clio' : route.query.google ? 'google' : ''))
  if (KEYS.includes(asked as Key)) return asked as Key
  return (statuses.value?.find(s => s.state === 'attention')?.key ?? KEYS[0]!) as Key
})
const choose = (key: Key) => navigateTo({ query: { i: key } }, { replace: true })

const needs = computed(() => (statuses.value ?? []).filter(s => s.state === 'attention').length)
const working = computed(() => (statuses.value ?? []).filter(s => s.state === 'ok' || s.state === 'test').length)
// On phones and tablets the list is one menu, so the chosen service's settings are on the first screen.
const menu = computed(() => ITEMS.map(i => ({ value: i.key, icon: i.icon, label: `${i.name}${statusOf(i.key) ? ` · ${statusOf(i.key)!.label}` : ''}` })))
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
          <USelect :model-value="selected" :items="menu" class="w-full lg:hidden" aria-label="Integration" @update:model-value="v => choose(v as Key)" />
          <ul class="hidden lg:block divide-y divide-default rounded-lg border border-default">
            <li v-for="item in ITEMS" :key="item.key" class="first:*:rounded-t-lg last:*:rounded-b-lg">
              <button
                type="button"
                class="flex w-full items-start gap-3 px-4 py-3 text-left"
                :class="item.key === selected ? 'bg-elevated' : 'hover:bg-elevated/50'"
                :aria-current="item.key === selected ? 'page' : undefined"
                @click="choose(item.key)"
              >
                <UIcon :name="item.icon" class="mt-0.5 size-4 text-muted shrink-0" />
                <span class="min-w-0 flex-1 text-sm">
                  <span class="flex items-start gap-2">
                    <span class="flex-1 font-medium text-highlighted">{{ item.name }}</span>
                    <UBadge v-if="statusOf(item.key)" :color="STATE[statusOf(item.key)!.state]" variant="subtle" size="sm" :label="statusOf(item.key)!.label" />
                  </span>
                  <span class="mt-0.5 block text-muted">{{ item.by }} · {{ statusOf(item.key)?.detail }}</span>
                </span>
              </button>
            </li>
          </ul>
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
