<script setup lang="ts">
/** One place for every setting, grouped by what it is for. */
const groups = useSettingsNav()
</script>

<template>
  <UDashboardPanel id="settings">
    <template #header>
      <AppNavbar title="Settings" />
    </template>

    <template #body>
      <div class="max-w-4xl space-y-8">
        <section v-for="g in groups" :key="g.section">
          <h2 class="text-sm font-semibold text-muted mb-3">
            {{ g.section }}
          </h2>
          <div class="grid gap-3 sm:grid-cols-2">
            <NuxtLink
              v-for="item in g.items"
              :key="item.to"
              :to="item.to"
              class="flex items-start gap-3 rounded-lg border border-default p-4 hover:bg-elevated/50 transition-colors"
            >
              <div class="size-9 shrink-0 rounded-md bg-primary/10 text-primary flex items-center justify-center">
                <UIcon :name="item.icon" class="size-5" />
              </div>
              <div class="min-w-0">
                <p class="font-medium">
                  {{ item.label }}
                </p>
                <p class="text-sm text-muted">
                  {{ item.description }}
                </p>
              </div>
            </NuxtLink>
          </div>
        </section>
      </div>
    </template>
  </UDashboardPanel>
</template>
