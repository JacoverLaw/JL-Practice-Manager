<script setup lang="ts">
import { watchDebounced } from '@vueuse/core'
import { canAccess } from '#shared/roles'

const nav = useNav()
const { user, clear } = useUserSession()
const searchOpen = ref(false)

const route = useRoute()
// The dashboard, then each group under its heading.
// Each stays highlighted on the pages under it, such as one matter's page.
const main = computed(() => {
  const pages = nav.value.filter(e => !e.section).map(e => ({ ...e, active: route.path === e.to || route.path.startsWith(`${e.to}/`) }))
  return [
    pages.filter(e => !e.group),
    ...NAV_GROUPS.map(g => pages.filter(e => e.group === g)).filter(g => g.length).map(g => [{ label: g[0]!.group!, type: 'label' as const }, ...g])
  ]
})
const NAV_UI = {
  label: 'text-muted font-medium pt-3',
  link: 'data-active:font-semibold'
}
// All settings pages sit behind one Settings button, which stays highlighted
// on any of them.
const settings = computed(() => [{
  label: 'Settings',
  icon: 'i-lucide-settings',
  to: '/settings',
  active: route.path === '/settings' || route.path.startsWith('/settings/')
}])

const term = ref('')
const found = ref<{ matters: { id: string, number: string, title: string, clientName: string }[], contacts: { id: string, displayName: string, type: string, email: string | null }[] }>({ matters: [], contacts: [] })
const searching = ref(false)
const canSearch = computed(() => !!user.value && canAccess(user.value.role, 'practice'))

watchDebounced(term, async (value) => {
  const q = value.trim()
  if (!q || !canSearch.value) {
    found.value = { matters: [], contacts: [] }
    return
  }
  searching.value = true
  try {
    const res = await $fetch('/api/search', { query: { q } })
    // Ignore a slow answer to something the user has since typed past.
    if (term.value.trim() === q) found.value = res
  }
  finally {
    searching.value = false
  }
}, { debounce: 150 })

const groups = computed(() => [
  {
    id: 'matters',
    label: 'Matters',
    ignoreFilter: true,
    items: found.value.matters.map(m => ({ label: m.title, suffix: `${m.number} · ${m.clientName}`, icon: 'i-lucide-briefcase', to: `/matters/${m.id}` }))
  },
  {
    id: 'contacts',
    label: 'Contacts',
    ignoreFilter: true,
    items: found.value.contacts.map(c => ({ label: c.displayName, suffix: c.email ?? undefined, icon: c.type === 'company' ? 'i-lucide-building-2' : 'i-lucide-user', to: `/contacts/${c.id}` }))
  },
  ...(canSearch.value
    ? [{ id: 'new', label: 'Create', items: [
        { label: 'New matter', icon: 'i-lucide-plus', to: '/matters/new' },
        { label: 'New contact', icon: 'i-lucide-plus', to: '/contacts' }
      ] }]
    : []),
  {
    id: 'go',
    label: 'Go to',
    items: [...nav.value, { label: 'Settings', icon: 'i-lucide-settings', to: '/settings' }].map(e => ({ label: e.label, icon: e.icon, to: e.to }))
  }
])

async function signOut() {
  await $fetch('/api/auth/logout', { method: 'POST' })
  await clear()
  await navigateTo('/login')
}

const userMenu = computed(() => [[
  { label: user.value?.email ?? '', type: 'label' as const },
  { label: 'Security', icon: 'i-lucide-key-round', to: '/settings/security' },
  { label: 'Sign out', icon: 'i-lucide-log-out', onSelect: signOut }
]])
</script>

<template>
  <UDashboardGroup>
    <!-- Its width is a share of the window, so a floor keeps the page names whole on small laptops. -->
    <UDashboardSidebar collapsible resizable class="lg:data-[collapsed=false]:min-w-52" :ui="{ footer: 'border-t border-default' }">
      <template #header="{ collapsed }">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="size-7 shrink-0 rounded-lg bg-primary text-inverted text-xs font-bold flex items-center justify-center">
            JL
          </div>
          <span v-if="!collapsed" class="font-semibold truncate">Jacover Law</span>
        </div>
      </template>

      <template #default="{ collapsed }">
        <UDashboardSearchButton :collapsed="collapsed" class="bg-transparent ring-default" />
        <UNavigationMenu :collapsed="collapsed" tooltip :items="main" orientation="vertical" :ui="{ ...NAV_UI, separator: collapsed ? '' : 'hidden' }" />
        <UNavigationMenu :collapsed="collapsed" tooltip :items="settings" orientation="vertical" :ui="NAV_UI" class="mt-auto" />
      </template>

      <template #footer="{ collapsed }">
        <UDropdownMenu :items="userMenu">
          <UButton
            color="neutral"
            variant="ghost"
            block
            :square="collapsed"
            :label="collapsed ? undefined : user?.name"
            icon="i-lucide-circle-user"
            class="justify-start"
          />
        </UDropdownMenu>
      </template>
    </UDashboardSidebar>

    <UDashboardSearch v-model:open="searchOpen" v-model:search-term="term" :groups="groups" :loading="searching" placeholder="Search matters and contacts, or jump to a page" />

    <slot />
  </UDashboardGroup>
</template>
