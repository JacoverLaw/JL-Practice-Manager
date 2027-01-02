<script setup lang="ts">
import { useMediaQuery } from '@vueuse/core'
import { canAccess } from '#shared/roles'

/**
 * The top bar on every page: UDashboardNavbar plus the New button and the
 * timers, which always sit at the far right so they are in the same place on
 * every screen.
 * Takes the same props and slots as UDashboardNavbar.
 *
 * A page about one thing (a matter, a contact) gives `parent`. The bar then
 * holds the way back, and the thing's whole name sits in a heading below it
 * with its status (#trailing), a line about it (#detail), its actions (#right)
 * and its sections (#tabs).
 *
 * Any page can give its sections (#tabs); they sit in a row under the bar.
 *
 * On phones and tablets the actions get a row of their own, so they never cover the title.
 */
defineOptions({ inheritAttrs: false })
const props = defineProps<{ title?: string, parent?: { label: string, to: string } }>()
const slots = useSlots()
const OWN = ['right', 'toggle', 'detail', 'tabs']
const passed = computed(() => props.parent ? [] : Object.keys(slots).filter(n => !OWN.includes(n)))
const narrow = useMediaQuery('(max-width: 1179px)')
const { user } = useUserSession()
const route = useRoute()
// Settings pages get a way back to the Settings page, unless the page has its own.
const backToSettings = computed(() => route.path.startsWith('/settings/') && !slots.leading)
// On a phone the open section can start out past the edge of the tab row.
const sections = useTemplateRef<HTMLElement>('sections')
onMounted(() => nextTick(() => sections.value?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'center' })))
const showTimers = computed(() => !!user.value && canAccess(user.value.role, 'practice'))
</script>

<template>
  <UDashboardNavbar v-bind="$attrs" :title="title" :ui="{ title: 'block' }">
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
    <template v-if="parent" #left>
      <UButton icon="i-lucide-arrow-left" color="neutral" variant="ghost" :to="parent.to" class="min-w-0" :label="parent.label" :aria-label="`Back to ${parent.label}`" />
    </template>
    <template v-if="backToSettings" #leading>
      <UButton icon="i-lucide-arrow-left" color="neutral" variant="ghost" to="/settings" aria-label="Back to settings" />
    </template>
    <template #right>
      <slot v-if="!parent && !narrow" name="right" />
      <NewMenu />
      <TimerMenu v-if="showTimers" />
    </template>
  </UDashboardNavbar>

  <div v-if="parent" class="shrink-0 border-b border-default px-4 sm:px-6">
    <div class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 py-4">
      <div class="min-w-0 flex-1 basis-80">
        <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <h1 class="text-lg font-semibold text-highlighted text-pretty wrap-anywhere">
            {{ title }}
          </h1>
          <slot name="trailing" />
        </div>
        <div v-if="slots.detail" class="mt-0.5 flex flex-wrap gap-x-3 text-sm text-muted empty:hidden">
          <slot name="detail" />
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <slot name="right" />
      </div>
    </div>
    <div v-if="slots.tabs" ref="sections" class="-mx-4 -mb-px overflow-x-auto px-4 pb-px sm:-mx-6 sm:px-6">
      <slot name="tabs" />
    </div>
  </div>
  <div v-else-if="slots.tabs" ref="sections" class="shrink-0 overflow-x-auto border-b border-default px-4 pt-1.5 sm:px-6">
    <slot name="tabs" />
  </div>
  <div v-if="!parent && narrow && slots.right" class="shrink-0 flex flex-wrap items-center gap-1.5 border-b border-default px-4 py-2 sm:px-6 empty:hidden">
    <slot name="right" />
  </div>
</template>
