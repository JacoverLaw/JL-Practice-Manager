<script setup lang="ts">
/**
 * Placeholder for modules that later phases deliver. Each real module replaces
 * this by adding its own page, which takes priority over this catch-all.
 */
definePageMeta({
  validate: route => !!findNavEntry(`/${route.params.module}`)?.phase
})

const route = useRoute()
const entry = computed(() => findNavEntry(route.path)!)
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <UDashboardNavbar :title="entry.label" />
    </template>
    <template #body>
      <div class="flex flex-col items-center justify-center text-center gap-3 py-24">
        <UIcon :name="entry.icon" class="size-10 text-muted" />
        <h1 class="text-xl font-semibold">
          {{ entry.label }}
        </h1>
        <p class="text-muted max-w-sm">
          This module is built in Phase {{ entry.phase }}.
        </p>
      </div>
    </template>
  </UDashboardPanel>
</template>
