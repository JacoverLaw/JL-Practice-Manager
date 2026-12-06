<script setup lang="ts">
import { canAccess } from '#shared/roles'

/**
 * The top bar on every page: UDashboardNavbar plus the New button and the
 * timers, which always sit at the far right so they are in the same place on
 * every screen.
 * Takes the same props and slots as UDashboardNavbar.
 */
defineOptions({ inheritAttrs: false })
const slots = useSlots()
const passed = computed(() => Object.keys(slots).filter(n => n !== 'right' && n !== 'toggle'))
const { user } = useUserSession()
const route = useRoute()
// Settings pages get a way back to the Settings page, unless the page has its own.
const backToSettings = computed(() => route.path.startsWith('/settings/') && !slots.leading)
const showTimers = computed(() => !!user.value && canAccess(user.value.role, 'practice'))
</script>

<template>
  <UDashboardNavbar v-bind="$attrs">
    <!-- Phones get the menu button that opens the sidebar; wider screens get
         a button that folds the sidebar down to icons. The folded state is
         remembered in a cookie by UDashboardGroup. -->
    <template #toggle="{ ui }">
      <UDashboardSidebarToggle :class="ui.toggle()" />
      <UDashboardSidebarCollapse class="hidden lg:inline-flex -ms-1.5" />
    </template>
    <template v-for="name in passed" #[name]="scope" :key="name">
      <slot :name="name" v-bind="scope ?? {}" />
    </template>
    <template v-if="backToSettings" #leading>
      <UButton icon="i-lucide-arrow-left" color="neutral" variant="ghost" to="/settings" aria-label="Back to settings" />
    </template>
    <template #right>
      <slot name="right" />
      <NewMenu />
      <TimerMenu v-if="showTimers" />
    </template>
  </UDashboardNavbar>
</template>
