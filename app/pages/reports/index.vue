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
    items: ACCOUNTING_REPORTS.map(r => ({ ...r, to: undefined as string | undefined }))
  },
  ...(user.value?.role && canAccess(user.value.role, 'trust')
    ? [{
        title: 'Trust',
        items: [
          { value: 'trust-balances', label: 'Client trust balances', description: 'What each client holds in trust', to: '/trust' },
          { value: 'trust-reconciliation', label: 'Trust reconciliation', description: 'Three-way reconciliation of the IOLTA', to: '/trust?tab=reconcile' }
        ]
      }]
    : [])
])

// On phones and tablets the same list is one menu, so the report itself is on the first screen.
const menu = computed(() => CATEGORIES.value.map(c => [{ type: 'label' as const, label: c.title }, ...c.items.map(r => ({ label: r.label, value: r.value }))]))
const picked = computed({
  get: () => report.value as string,
  set: (v) => {
    if (isReport(v)) report.value = v
    else for (const c of CATEGORIES.value) for (const r of c.items) if (r.value === v && r.to) navigateTo(r.to)
  }
})
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Reports" />
    </template>
    <template #body>
      <div class="flex flex-col lg:flex-row gap-6">
        <USelect v-model="picked" :items="menu" class="w-full sm:w-72 lg:hidden" aria-label="Report" />
        <nav class="hidden lg:block lg:w-56 shrink-0 space-y-5" aria-label="Reports">
          <div v-for="c in CATEGORIES" :key="c.title">
            <h2 class="px-2.5 mb-1 text-sm text-muted">
              {{ c.title }}
            </h2>
            <ul class="space-y-0.5">
              <li v-for="r in c.items" :key="r.value">
                <NuxtLink
                  v-if="r.to"
                  :to="r.to"
                  class="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm hover:bg-elevated/50"
                  :title="r.description"
                >
                  <span class="flex-1">{{ r.label }}</span>
                  <UIcon name="i-lucide-chevron-right" class="size-4 text-dimmed" />
                </NuxtLink>
                <button
                  v-else
                  type="button"
                  class="w-full text-left rounded-md px-2.5 py-1.5 text-sm"
                  :class="report === r.value ? 'bg-elevated text-primary font-medium' : 'hover:bg-elevated/50'"
                  :aria-current="report === r.value ? 'page' : undefined"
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
