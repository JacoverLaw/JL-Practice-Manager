<script setup lang="ts">
definePageMeta({ area: 'practice' })

const { user } = useUserSession()
const nav = useNav()
const upcoming = computed(() => nav.value.filter(e => e.phase))
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <UDashboardNavbar title="Dashboard" />
    </template>

    <template #body>
      <div class="max-w-3xl space-y-6">
        <div>
          <h1 class="text-2xl font-bold">
            Welcome, {{ user?.name }}
          </h1>
          <p class="text-muted">
            Matters, contacts, timers, time and expenses are live. More modules appear here as each phase ships.
          </p>
        </div>

        <UAlert
          v-if="user && !user.totpEnabled"
          color="warning"
          variant="subtle"
          icon="i-lucide-shield-alert"
          title="Turn on two-step sign-in"
          description="Add an authenticator app before any client or financial data is stored here."
          :actions="[{ label: 'Set up', to: '/settings/security' }]"
        />

        <div class="flex gap-2">
          <UButton icon="i-lucide-plus" label="New matter" to="/matters/new" />
          <UButton color="neutral" variant="outline" icon="i-lucide-briefcase" label="Matters" to="/matters" />
          <UButton color="neutral" variant="outline" icon="i-lucide-users" label="Contacts" to="/contacts" />
        </div>

        <UCard>
          <template #header>
            <h2 class="font-semibold">
              Coming next
            </h2>
          </template>
          <ul class="divide-y divide-default -my-2">
            <li v-for="e in upcoming" :key="e.to" class="flex items-center gap-3 py-2.5">
              <UIcon :name="e.icon" class="size-4 text-muted" />
              <span class="flex-1">{{ e.label }}</span>
              <UBadge color="neutral" variant="subtle" :label="`Phase ${e.phase}`" />
            </li>
          </ul>
        </UCard>
      </div>
    </template>
  </UDashboardPanel>
</template>
