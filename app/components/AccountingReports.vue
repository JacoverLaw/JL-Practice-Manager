<script setup lang="ts">
import { formatCents } from '#shared/practice'

/** Profit and loss, balance sheet, trial balance, receivables and payables for a chosen period, each downloadable. */
const report = ref<'profit-and-loss' | 'balance-sheet' | 'trial-balance' | 'receivables' | 'payables' | 'payees'>('profit-and-loss')
const REPORTS = [
  { label: 'Profit and loss', value: 'profit-and-loss' },
  { label: 'Balance sheet', value: 'balance-sheet' },
  { label: 'Trial balance', value: 'trial-balance' },
  { label: 'Receivables', value: 'receivables' },
  { label: 'Payables', value: 'payables' },
  { label: 'Payees (1099)', value: 'payees' }
]
const { period, customFrom, customTo, range, periods } = useReportPeriod('this_year')
// A balance sheet or trial balance is as of a day; a future period end means "as of today".
const asOf = computed(() => range.value.to > today() ? today() : range.value.to)
const query = computed(() => report.value === 'profit-and-loss' ? { from: range.value.from, to: range.value.to } : { to: asOf.value })

const { data: pl } = await useFetch('/api/accounting/reports/profit-and-loss', { query: computed(() => ({ from: range.value.from, to: range.value.to })), transform: r => r as Exclude<typeof r, string> })
const { data: bs } = await useFetch('/api/accounting/reports/balance-sheet', { query: computed(() => ({ to: asOf.value })), transform: r => r as Exclude<typeof r, string> })
// Receivables and payables are not in the cash-basis books; they come from invoices and bills.
const { data: ar } = await useFetch('/api/accounting/reports/receivables', { query: computed(() => ({ to: asOf.value })), transform: r => r as Exclude<typeof r, string> })
const { data: ap } = await useFetch('/api/accounting/reports/payables', { query: computed(() => ({ to: asOf.value })), transform: r => r as Exclude<typeof r, string> })
const { data: tb } = await useFetch('/api/accounting/reports/trial-balance', { query: computed(() => ({ to: asOf.value })), transform: r => r as Exclude<typeof r, string> })

// Payees are counted by calendar year: the year the chosen period ends in.
const payeeYear = computed(() => Number(range.value.to.slice(0, 4)))
const { data: payees, refresh: refreshPayees } = await useFetch('/api/accounting/reports/payees', { query: computed(() => ({ year: payeeYear.value })), transform: r => r as Exclude<typeof r, string> })
async function mark1099(id: string, vendor1099: boolean) {
  await $fetch(`/api/accounting/payees/${id}`, { method: 'PUT', body: { vendor1099 } })
  await refreshPayees()
}

const exportUrl = computed(() => {
  if (report.value === 'payees') return `/api/accounting/reports/payees?format=csv&year=${payeeYear.value}`
  const q = new URLSearchParams({ format: 'csv' })
  for (const [k, v] of Object.entries(query.value)) if (v) q.set(k, v)
  return `/api/accounting/reports/${report.value}?${q}`
})
const journalUrl = computed(() => {
  const q = new URLSearchParams({ format: 'csv' })
  if (range.value.from) q.set('from', range.value.from)
  q.set('to', range.value.to)
  return `/api/accounting/reports/journal?${q}`
})

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d?: string) => d ? day.format(new Date(`${d}T00:00:00Z`)) : 'the start'
/** Negative amounts in parentheses, the way statements show them. */
const money = (cents: number) => cents < 0 ? `(${formatCents(-cents)})` : formatCents(cents)
const registerLink = (id: string) => ({ path: `/accounting/accounts/${id}`, query: report.value === 'profit-and-loss' ? { from: range.value.from, to: range.value.to } : { to: asOf.value } })
</script>

<template>
  <div class="space-y-4 max-w-5xl">
    <div class="flex flex-wrap items-end gap-3">
      <UTabs v-model="report" :items="REPORTS" :content="false" size="xs" />
      <USelect v-model="period" :items="periods" class="w-36" />
      <template v-if="period === 'custom'">
        <UInput v-if="report === 'profit-and-loss'" v-model="customFrom" type="date" aria-label="From" />
        <UInput v-model="customTo" type="date" aria-label="To" />
      </template>
      <span class="flex-1" />
      <UButton color="neutral" variant="ghost" icon="i-lucide-list" label="Journal" :to="journalUrl" external title="Every entry in the period, for your accountant" />
      <UButton color="neutral" variant="outline" icon="i-lucide-download" label="Export" :to="exportUrl" external />
    </div>

    <UCard v-if="report === 'profit-and-loss' && pl" class="max-w-3xl" :ui="{ body: 'p-0 sm:p-0' }">
      <template #header>
        <h2 class="font-semibold">
          Profit and loss
        </h2>
        <p class="text-sm text-muted">
          {{ date(pl.from) }} to {{ date(pl.to) }} · cash basis
        </p>
      </template>
      <table class="w-full text-sm" data-testid="report-pl">
        <tbody>
          <tr class="bg-elevated/50">
            <th colspan="2" class="px-4 py-2 text-left font-medium">
              Income
            </th>
          </tr>
          <tr v-for="a in pl.income" :key="a.id" class="border-t border-default">
            <td class="px-4 py-2">
              <NuxtLink :to="registerLink(a.id)" class="hover:underline"><span class="font-mono text-muted mr-2">{{ a.code }}</span>{{ a.name }}</NuxtLink>
            </td>
            <td class="px-4 py-2 text-right tabular-nums">
              {{ money(a.balanceCents) }}
            </td>
          </tr>
          <tr class="border-t border-default font-medium">
            <td class="px-4 py-2">
              Total income
            </td>
            <td class="px-4 py-2 text-right tabular-nums">
              {{ money(pl.incomeCents) }}
            </td>
          </tr>
          <tr class="bg-elevated/50 border-t border-default">
            <th colspan="2" class="px-4 py-2 text-left font-medium">
              Expenses
            </th>
          </tr>
          <tr v-for="a in pl.expenses" :key="a.id" class="border-t border-default">
            <td class="px-4 py-2">
              <NuxtLink :to="registerLink(a.id)" class="hover:underline"><span class="font-mono text-muted mr-2">{{ a.code }}</span>{{ a.name }}</NuxtLink>
            </td>
            <td class="px-4 py-2 text-right tabular-nums">
              {{ money(a.balanceCents) }}
            </td>
          </tr>
          <tr class="border-t border-default font-medium">
            <td class="px-4 py-2">
              Total expenses
            </td>
            <td class="px-4 py-2 text-right tabular-nums">
              {{ money(pl.expenseCents) }}
            </td>
          </tr>
          <tr class="border-t-2 border-default font-semibold text-base">
            <td class="px-4 py-3">
              Net income
            </td>
            <td class="px-4 py-3 text-right tabular-nums" :class="pl.netCents < 0 ? 'text-error' : ''" data-testid="net-income">
              {{ money(pl.netCents) }}
            </td>
          </tr>
        </tbody>
      </table>
    </UCard>

    <UCard v-else-if="report === 'balance-sheet' && bs" class="max-w-3xl" :ui="{ body: 'p-0 sm:p-0' }">
      <template #header>
        <div class="flex items-center gap-3">
          <div class="flex-1">
            <h2 class="font-semibold">
              Balance sheet
            </h2>
            <p class="text-sm text-muted">
              As of {{ date(bs.asOf) }} · cash basis
            </p>
          </div>
          <UBadge :color="bs.balances ? 'success' : 'error'" variant="subtle" :label="bs.balances ? 'In balance' : 'Out of balance'" />
        </div>
      </template>
      <table class="w-full text-sm" data-testid="report-bs">
        <tbody>
          <template v-for="section in [{ title: 'Assets', rows: bs.assets, total: bs.assetCents }, { title: 'Liabilities', rows: bs.liabilities, total: bs.liabilityCents }]" :key="section.title">
            <tr class="bg-elevated/50 border-t border-default first:border-t-0">
              <th colspan="2" class="px-4 py-2 text-left font-medium">
                {{ section.title }}
              </th>
            </tr>
            <tr v-for="a in section.rows" :key="a.id" class="border-t border-default">
              <td class="px-4 py-2">
                <NuxtLink :to="registerLink(a.id)" class="hover:underline"><span class="font-mono text-muted mr-2">{{ a.code }}</span>{{ a.name }}</NuxtLink>
              </td>
              <td class="px-4 py-2 text-right tabular-nums">
                {{ money(a.balanceCents) }}
              </td>
            </tr>
            <tr class="border-t border-default font-medium">
              <td class="px-4 py-2">
                Total {{ section.title.toLowerCase() }}
              </td>
              <td class="px-4 py-2 text-right tabular-nums">
                {{ money(section.total) }}
              </td>
            </tr>
          </template>
          <tr class="bg-elevated/50 border-t border-default">
            <th colspan="2" class="px-4 py-2 text-left font-medium">
              Equity
            </th>
          </tr>
          <tr v-for="a in bs.equity" :key="a.id" class="border-t border-default">
            <td class="px-4 py-2">
              <NuxtLink :to="registerLink(a.id)" class="hover:underline"><span class="font-mono text-muted mr-2">{{ a.code }}</span>{{ a.name }}</NuxtLink>
            </td>
            <td class="px-4 py-2 text-right tabular-nums">
              {{ money(a.balanceCents) }}
            </td>
          </tr>
          <tr v-if="bs.priorEarningsCents" class="border-t border-default">
            <td class="px-4 py-2">
              Earnings from earlier years
            </td>
            <td class="px-4 py-2 text-right tabular-nums">
              {{ money(bs.priorEarningsCents) }}
            </td>
          </tr>
          <tr class="border-t border-default">
            <td class="px-4 py-2">
              Net income this year
            </td>
            <td class="px-4 py-2 text-right tabular-nums">
              {{ money(bs.currentEarningsCents) }}
            </td>
          </tr>
          <tr class="border-t border-default font-medium">
            <td class="px-4 py-2">
              Total equity
            </td>
            <td class="px-4 py-2 text-right tabular-nums">
              {{ money(bs.equityCents) }}
            </td>
          </tr>
          <tr class="border-t-2 border-default font-semibold">
            <td class="px-4 py-3">
              Total liabilities and equity
            </td>
            <td class="px-4 py-3 text-right tabular-nums">
              {{ money(bs.liabilityCents + bs.equityCents) }}
            </td>
          </tr>
        </tbody>
      </table>
      <template v-if="ar && ap" #footer>
        <p class="text-sm text-muted" data-testid="bs-not-in-books">
          Not in cash-basis books: clients owed
          <button type="button" class="text-default font-medium tabular-nums hover:underline" @click="report = 'receivables'">{{ formatCents(ar.owedCents) }}</button>
          on unpaid invoices, and the firm owed
          <button type="button" class="text-default font-medium tabular-nums hover:underline" @click="report = 'payables'">{{ formatCents(ap.owedCents) }}</button>
          on unpaid bills.
        </p>
      </template>
    </UCard>

    <AgingReport v-else-if="report === 'receivables' && ar" kind="receivables" :report="ar" />
    <AgingReport v-else-if="report === 'payables' && ap" kind="payables" :report="ap" />

    <UCard v-else-if="report === 'trial-balance' && tb" class="max-w-3xl" :ui="{ body: 'p-0 sm:p-0' }">
      <template #header>
        <div class="flex items-center gap-3">
          <div class="flex-1">
            <h2 class="font-semibold">
              Trial balance
            </h2>
            <p class="text-sm text-muted">
              As of {{ date(tb.asOf) }}
            </p>
          </div>
          <UBadge :color="tb.balances ? 'success' : 'error'" variant="subtle" :label="tb.balances ? 'In balance' : 'Out of balance'" />
        </div>
      </template>
      <table class="w-full text-sm">
        <thead class="bg-elevated/50 text-muted">
          <tr>
            <th class="px-4 py-2 text-left font-medium">
              Account
            </th>
            <th class="px-4 py-2 text-right font-medium">
              Debit
            </th>
            <th class="px-4 py-2 text-right font-medium">
              Credit
            </th>
          </tr>
        </thead>
        <tbody class="divide-y divide-default">
          <tr v-for="r in tb.rows" :key="r.id">
            <td class="px-4 py-2">
              <NuxtLink :to="registerLink(r.id)" class="hover:underline"><span class="font-mono text-muted mr-2">{{ r.code }}</span>{{ r.name }}</NuxtLink>
            </td>
            <td class="px-4 py-2 text-right tabular-nums">
              {{ r.debitCents ? formatCents(r.debitCents) : '' }}
            </td>
            <td class="px-4 py-2 text-right tabular-nums">
              {{ r.creditCents ? formatCents(r.creditCents) : '' }}
            </td>
          </tr>
          <tr class="font-semibold">
            <td class="px-4 py-3">
              Total
            </td>
            <td class="px-4 py-3 text-right tabular-nums">
              {{ formatCents(tb.debitCents) }}
            </td>
            <td class="px-4 py-3 text-right tabular-nums">
              {{ formatCents(tb.creditCents) }}
            </td>
          </tr>
        </tbody>
      </table>
    </UCard>

    <UCard v-if="report === 'payees' && payees" class="max-w-3xl" :ui="{ body: 'p-0 sm:p-0' }">
      <template #header>
        <h2 class="font-semibold">
          Payments by payee
        </h2>
        <p class="text-sm text-muted">
          Calendar year {{ payees.year }} · from bank and card lines that name who was paid
        </p>
      </template>
      <table v-if="payees.rows.length" class="w-full text-sm">
        <thead class="bg-elevated/50 text-muted">
          <tr>
            <th class="px-4 py-2 text-left font-medium">
              Payee
            </th>
            <th class="px-4 py-2 text-right font-medium">
              From the bank account
            </th>
            <th class="px-4 py-2 text-right font-medium">
              By card
            </th>
            <th class="px-4 py-2 text-right font-medium">
              Gets a 1099
            </th>
          </tr>
        </thead>
        <tbody class="divide-y divide-default">
          <tr v-for="r in payees.rows" :key="r.id">
            <td class="px-4 py-2">
              {{ r.name }} <span class="text-muted">· {{ r.count }} payment{{ r.count === 1 ? '' : 's' }}</span>
            </td>
            <td class="px-4 py-2 text-right tabular-nums font-medium">
              {{ money(r.bankCents) }}
            </td>
            <td class="px-4 py-2 text-right tabular-nums text-muted">
              {{ money(r.cardCents) }}
            </td>
            <td class="px-4 py-2">
              <USwitch :model-value="r.vendor1099" size="sm" class="justify-end" :aria-label="`${r.name} gets a 1099`" @update:model-value="v => mark1099(r.id, v)" />
            </td>
          </tr>
        </tbody>
      </table>
      <p v-else class="px-4 py-6 text-sm text-muted">
        No payments name a payee in {{ payees.year }} yet. Choose "Paid to" when entering a bank line, and it will be counted here.
      </p>
      <template #footer>
        <p class="text-sm text-muted">
          A 1099 counts what was paid from the bank account. Card payments are reported by the card company, so they are shown apart. Check the filing threshold and who qualifies with your accountant.
        </p>
      </template>
    </UCard>
  </div>
</template>
