<script setup lang="ts">
import { formatCents } from '#shared/practice'
import { payrollBankState } from '#shared/payroll'
import type { PayrollDraft } from '~/components/PayrollRunModal.vue'

/** Payroll from Gusto: each run entered in the books as wages, taxes, withholdings and net pay, and matched to its bank withdrawals. */
const emit = defineEmits<{ changed: [] }>()
const toast = useToast()
const year = ref<number | null>(null)
const { data, refresh } = await useFetch('/api/payroll', { query: computed(() => (year.value ? { year: year.value } : {})) })
watch(data, d => { if (d && !year.value) year.value = d.year }, { immediate: true })
const t = computed(() => data.value?.totals)

const importOpen = ref(false)
const formOpen = ref(false)
const draft = ref<PayrollDraft | null>(null)
const viewOpen = ref(false)
const viewing = ref<string | null>(null)
function review(d: PayrollDraft | null) {
  draft.value = d
  importOpen.value = false
  formOpen.value = true
}
function show(id: string) {
  viewing.value = id
  viewOpen.value = true
}
async function done(message: string) {
  toast.add({ title: message, color: 'success' })
  await refresh()
  emit('changed')
}

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const date = (d: string | null) => d ? day.format(new Date(`${d}T00:00:00Z`)) : ''
const short = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
const period = (a: string | null, b: string | null) => a && b ? `${short.format(new Date(`${a}T00:00:00Z`))} to ${short.format(new Date(`${b}T00:00:00Z`))}` : ''
</script>

<template>
  <div class="space-y-4">
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div class="rounded-lg border border-default px-4 py-3">
        <div class="text-xs text-muted">
          Gross wages in {{ data?.year }}
        </div>
        <div class="text-xl font-semibold tabular-nums">
          {{ formatCents(t?.grossCents ?? 0) }}
        </div>
        <div class="text-xs text-muted">
          {{ t?.runs === 1 ? '1 payroll run' : `${t?.runs ?? 0} payroll runs` }}
        </div>
      </div>
      <div class="rounded-lg border border-default px-4 py-3">
        <div class="text-xs text-muted">
          Employer taxes
        </div>
        <div class="text-xl font-semibold tabular-nums">
          {{ formatCents(t?.employerTaxesCents ?? 0) }}
        </div>
        <div class="text-xs text-muted">
          Withheld from pay {{ formatCents((t?.employeeTaxesCents ?? 0) + (t?.deductionsCents ?? 0)) }}
        </div>
      </div>
      <div class="rounded-lg border border-default px-4 py-3">
        <div class="text-xs text-muted">
          Net pay
        </div>
        <div class="text-xl font-semibold tabular-nums">
          {{ formatCents(t?.netPayCents ?? 0) }}
        </div>
      </div>
      <div class="rounded-lg border px-4 py-3" :class="data?.owedCents ? 'border-warning/40' : 'border-default'">
        <div class="text-xs text-muted">
          Payroll liabilities owed
        </div>
        <div class="text-xl font-semibold tabular-nums">
          {{ formatCents(data?.owedCents ?? 0) }}
        </div>
        <div class="text-xs text-muted">
          Held back, not yet paid on
        </div>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <div class="flex items-center gap-1">
        <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-chevron-left" aria-label="Earlier year" @click="year = (year ?? 0) - 1" />
        <span class="text-sm tabular-nums w-10 text-center">{{ year }}</span>
        <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-chevron-right" aria-label="Later year" @click="year = (year ?? 0) + 1" />
      </div>
      <span class="flex-1" />
      <UButton color="neutral" variant="subtle" icon="i-lucide-pencil" label="Enter by hand" @click="review(null)" />
      <UButton icon="i-lucide-upload" label="Bring in from Gusto" @click="importOpen = true" />
    </div>

    <UCard :ui="{ body: 'p-0 sm:p-0' }">
      <div v-if="data?.rows.length" class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-left text-xs text-muted uppercase tracking-wide border-b border-default">
              <th class="py-2 px-4 font-medium">
                Payday
              </th>
              <th class="py-2 pr-4 font-medium">
                Period
              </th>
              <th class="py-2 pr-4 font-medium text-right">
                Gross
              </th>
              <th class="py-2 pr-4 font-medium text-right">
                Withheld
              </th>
              <th class="py-2 pr-4 font-medium text-right">
                Net pay
              </th>
              <th class="py-2 pr-4 font-medium text-right">
                Employer taxes
              </th>
              <th class="py-2 pr-4 font-medium">
                Bank
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-for="r in data.rows" :key="r.id" class="hover:bg-elevated/50 cursor-pointer" :class="r.status === 'void' ? 'text-muted line-through' : ''" @click="show(r.id)">
              <td class="py-2.5 px-4">
                <div class="font-medium text-highlighted">
                  {{ date(r.checkDate) }}
                </div>
                <div class="text-xs text-muted">
                  {{ r.people === 1 ? '1 person' : `${r.people} people` }} · left the bank {{ date(r.debitDate) }}
                </div>
              </td>
              <td class="py-2.5 pr-4 whitespace-nowrap">
                {{ period(r.periodStart, r.periodEnd) }}
              </td>
              <td class="py-2.5 pr-4 text-right tabular-nums">
                {{ formatCents(r.grossCents) }}
              </td>
              <td class="py-2.5 pr-4 text-right tabular-nums">
                {{ formatCents(r.employeeTaxesCents + r.deductionsCents) }}
              </td>
              <td class="py-2.5 pr-4 text-right tabular-nums">
                {{ formatCents(r.netPayCents) }}
              </td>
              <td class="py-2.5 pr-4 text-right tabular-nums">
                {{ formatCents(r.employerTaxesCents + r.employerContributionsCents) }}
              </td>
              <td class="py-2.5 pr-4">
                <UBadge :color="payrollBankState({ status: r.status, withdrawals: r.withdrawals.length, matched: r.matched }).color" variant="subtle" size="sm" :label="payrollBankState({ status: r.status, withdrawals: r.withdrawals.length, matched: r.matched }).label" />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="flex flex-col items-center text-center gap-2 py-16 px-4">
        <UIcon name="i-lucide-users" class="size-9 text-muted" />
        <p class="font-medium">
          No payroll in {{ year }} yet.
        </p>
        <p class="text-muted text-sm max-w-md">
          Download the Payroll journal report from Gusto as CSV and bring it in here. Each run is entered as wages, taxes, withholdings and net pay, and its withdrawals are matched on the Bank tab.
        </p>
      </div>
    </UCard>

    <PayrollImportModal v-model:open="importOpen" @review="review" />
    <PayrollRunModal
      v-model:open="formOpen" :draft="draft" :accounts="data?.accounts ?? []" :banks="data?.banks ?? []"
      :officer-account-id="data?.officerAccountId ?? null" :today="data?.today ?? ''" @done="done"
    />
    <PayrollRunView v-model:open="viewOpen" :run-id="viewing" @done="done" />
  </div>
</template>
