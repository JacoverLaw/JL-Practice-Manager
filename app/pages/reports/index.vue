<script setup lang="ts">
import { ACCOUNTING_REPORTS, type AccountingReport } from '#shared/accounting'
import { canAccess } from '#shared/roles'

/**
 * Every report in one place, sorted into categories. Accounting reports open
 * here; reports that live on their own screen (trust) are linked.
 */
definePageMeta({ area: 'reports' })

const route = useRoute()
const router = useRouter()
const { user } = useUserSession()

const isReport = (v: unknown): v is AccountingReport => ACCOUNTING_REPORTS.some(r => r.value === v)
const report = ref<AccountingReport>(isReport(route.query.report) ? route.query.report : 'profit-and-loss')
watch(report, r => router.replace({ query: { report: r } }))

const CATEGORIES = computed(() => [
  {
    title: 'Accounting',
    icon: 'i-lucide-landmark',
    items: ACCOUNTING_REPORTS.map(r => ({ ...r, to: undefined as string | undefined }))
  },
  ...(user.value?.role && canAccess(user.value.role, 'trust')
    ? [{
        title: 'Trust',
        icon: 'i-lucide-shield',
        items: [
          { value: 'trust-balances', label: 'Client trust balances', description: 'What each client holds in trust', to: '/trust' },
          { value: 'trust-reconciliation', label: 'Trust reconciliation', description: 'Three-way reconciliation of the IOLTA', to: '/trust?tab=reconcile' }
        ]
      }]
    : [])
])
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Reports" />
    </template>
    <template #body>
      <div class="flex flex-col lg:flex-row gap-6">
        <nav class="lg:w-60 shrink-0 space-y-5" aria-label="Reports">
          <div v-for="c in CATEGORIES" :key="c.title">
            <p class="flex items-center gap-1.5 px-2 mb-1 text-xs font-medium uppercase tracking-wide text-muted">
              <UIcon :name="c.icon" class="size-3.5" />{{ c.title }}
            </p>
            <ul class="space-y-0.5">
              <li v-for="r in c.items" :key="r.value">
                <NuxtLink
                  v-if="r.to"
                  :to="r.to"
                  class="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-elevated"
                  :title="r.description"
                >
                  <span class="flex-1">{{ r.label }}</span>
                  <UIcon name="i-lucide-arrow-up-right" class="size-3.5 text-muted" />
                </NuxtLink>
                <button
                  v-else
                  type="button"
                  class="w-full text-left rounded-md px-2 py-1.5 text-sm"
                  :class="report === r.value ? 'bg-primary/10 text-primary font-medium' : 'hover:bg-elevated'"
                  :title="r.description"
                  @click="report = r.value as AccountingReport"
                >
                  {{ r.label }}
                </button>
              </li>
            </ul>
          </div>
        </nav>
        <div class="flex-1 min-w-0">
          <AccountingReports v-model:report="report" />
        </div>
      </div>
    </template>
  </UDashboardPanel>
</template>
