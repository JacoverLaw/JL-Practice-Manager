<script setup lang="ts">
const nav = useNav()
const { user, clear } = useUserSession()
const searchOpen = ref(false)

const main = computed(() => nav.value.filter(e => !e.to.startsWith('/settings')))
const settings = computed(() => nav.value.filter(e => e.to.startsWith('/settings')))

const groups = computed(() => [{
  id: 'go',
  label: 'Go to',
  items: nav.value.map(e => ({ label: e.label, icon: e.icon, to: e.to }))
}])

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
    <UDashboardSidebar collapsible resizable :ui="{ footer: 'border-t border-default' }">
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
        <UNavigationMenu :collapsed="collapsed" :items="main" orientation="vertical" />
        <UNavigationMenu :collapsed="collapsed" :items="settings" orientation="vertical" class="mt-auto" />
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

    <UDashboardSearch v-model:open="searchOpen" :groups="groups" placeholder="Search or jump to…" />

    <slot />
  </UDashboardGroup>
</template>
