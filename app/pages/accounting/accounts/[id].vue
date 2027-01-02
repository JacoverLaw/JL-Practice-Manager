<script setup lang="ts">
import { formatCents } from '#shared/practice'
import { ACCOUNT_TYPES, isDebitNormal, type AccountType, type ReportPeriod } from '#shared/accounting'

definePageMeta({ area: 'accounting' })

interface AccountRegister {
  account: { id: string, code: string, name: string, type: AccountType }
  from?: string
  to?: string
  openingCents: number
  closingCents: number
  lines: { lineId: string, entryId: string, date: string, memo: string, source: string, debitCents: number, creditCents: number, against: string, balanceCents: number }[]
}

const route = useRoute()
const q = route.query as { from?: string, to?: string }
const linked = !!(q.from || q.to)
const { period, customFrom, customTo, range, periods } = useReportPeriod((linked ? 'custom' : 'this_year') as ReportPeriod)
if (linked) {
  customFrom.value = q.from ?? ''
  customTo.value = q.to ?? today()
}
const url = computed(() => `/api/accounting/accounts/${route.params.id}`)
const { data, error } = await useFetch<AccountRegister>(url, { query: range })
if (error.value) throw createError({ statusCode: 404, statusMessage: 'Account not found', fatal: true })

const account = computed(() => data.value!.account)
const typeLabel = computed(() => ACCOUNT_TYPES.find(t => t.value === account.value.type)?.label)
const exportUrl = computed(() => {
  const p = new URLSearchParams({ format: 'csv' })
  if (range.value.from) p.set('from', range.value.from)
  p.set('to', range.value.to)
  return `${url.value}?${p}`
})
const SOURCE: Record<string, string> = { trust: 'Trust', payment: 'Payment', manual: 'By hand', bank: 'Bank', bill: 'Expense', payroll: 'Payroll' }
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string) => day.format(new Date(`${d}T00:00:00Z`))
const money = (cents: number) => cents < 0 ? `(${formatCents(-cents)})` : formatCents(cents)
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar :title="`${account.code} ${account.name}`" :parent="{ label: 'Accounts', to: '/accounting' }">
        <template #trailing>
          <UBadge color="neutral" variant="subtle" :label="typeLabel" />
        </template>
        <template #detail>
          {{ isDebitNormal(account.type) ? 'Debits increase this account' : 'Credits increase this account' }}
        </template>
        <template #right>
          <UButton color="neutral" variant="outline" icon="i-lucide-download" label="Export" :to="exportUrl" external />
        </template>
      </AppNavbar>
      <UDashboardToolbar class="flex-wrap py-2">
        <USelect v-model="period" :items="periods" class="w-36" />
        <template v-if="period === 'custom'">
          <UInput v-model="customFrom" type="date" aria-label="From" />
          <UInput v-model="customTo" type="date" aria-label="To" />
        </template>
        <span class="ml-auto flex items-baseline gap-2 text-sm text-muted">Closing balance <span class="text-2xl font-semibold text-highlighted">{{ money(data!.closingCents) }}</span></span>
      </UDashboardToolbar>
    </template>

    <template #body>
      <UCard :ui="{ body: 'p-0 sm:p-0' }">
        <div class="overflow-x-auto"><table class="w-full min-w-[44rem] text-sm">
          <thead class="bg-elevated/50 text-muted">
            <tr>
              <th class="px-4 py-2 text-left font-medium">
                Date
              </th>
              <th class="px-4 py-2 text-left font-medium">
                Description
              </th>
              <th class="px-4 py-2 text-left font-medium">
                Against
              </th>
              <th class="px-4 py-2 text-right font-medium">
                Debit
              </th>
              <th class="px-4 py-2 text-right font-medium">
                Credit
              </th>
              <th class="px-4 py-2 text-right font-medium">
                Balance
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="data!.from" class="text-muted">
              <td class="px-4 py-2 whitespace-nowrap">
                {{ date(data!.from) }}
              </td>
              <td class="px-4 py-2" colspan="4">
                Opening balance
              </td>
              <td class="px-4 py-2 text-right tabular-nums">
                {{ money(data!.openingCents) }}
              </td>
            </tr>
            <tr v-for="l in data!.lines" :key="l.lineId">
              <td class="px-4 py-2 whitespace-nowrap align-top">
                {{ date(l.date) }}
              </td>
              <td class="px-4 py-2 align-top">
                <span class="text-highlighted">{{ l.memo }}</span>
                <span class="block text-muted">{{ SOURCE[l.source] ?? l.source }}</span>
              </td>
              <td class="px-4 py-2 text-muted align-top">
                {{ l.against }}
              </td>
              <td class="px-4 py-2 text-right tabular-nums align-top">
                {{ l.debitCents ? formatCents(l.debitCents) : '' }}
              </td>
              <td class="px-4 py-2 text-right tabular-nums align-top">
                {{ l.creditCents ? formatCents(l.creditCents) : '' }}
              </td>
              <td class="px-4 py-2 text-right tabular-nums font-medium align-top">
                {{ money(l.balanceCents) }}
              </td>
            </tr>
            <tr v-if="!data!.lines.length">
              <td colspan="6" class="px-4 py-8 text-center text-muted">
                No entries in this period.
              </td>
            </tr>
            <tr class="font-semibold">
              <td class="px-4 py-3" colspan="5">
                Closing balance
              </td>
              <td class="px-4 py-3 text-right tabular-nums" data-testid="closing-balance">
                {{ money(data!.closingCents) }}
              </td>
            </tr>
          </tbody>
        </table></div>
      </UCard>
    </template>
  </UDashboardPanel>
</template>
