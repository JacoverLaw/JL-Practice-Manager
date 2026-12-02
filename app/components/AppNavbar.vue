<script setup lang="ts">
import { canAccess } from '#shared/roles'

/**
 * The top bar on every page: UDashboardNavbar plus the timers, which always
 * sit at the far right so they are in the same place on every screen.
 * Takes the same props and slots as UDashboardNavbar.
 */
defineOptions({ inheritAttrs: false })
const slots = useSlots()
const passed = computed(() => Object.keys(slots).filter(n => n !== 'right'))
const { user } = useUserSession()
const showTimers = computed(() => !!user.value && canAccess(user.value.role, 'practice'))
</script>

<template>
  <UDashboardNavbar v-bind="$attrs">
    <template v-for="name in passed" #[name]="scope" :key="name">
      <slot :name="name" v-bind="scope ?? {}" />
    </template>
    <template #right>
      <slot name="right" />
      <TimerMenu v-if="showTimers" />
    </template>
  </UDashboardNavbar>
</template>
