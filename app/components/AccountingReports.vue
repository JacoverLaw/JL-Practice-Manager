<script setup lang="ts">
import { formatCents } from '#shared/practice'
import type { AccountingReport } from '#shared/accounting'

/** Profit and loss, balance sheet, trial balance, receivables and payables for a chosen period, each downloadable. */
const report = defineModel<AccountingReport>('report', { default: 'profit-and-loss' })
const { period, customFrom, customTo, range, periods } = useReportPeriod('this_year')
// A balance sheet or trial balance is as of a day; a future period end means "as of today".
const asOf = computed(() => range.value.to > today() ? today() : range.value.to)
const query = computed<Record<string, string | undefined>>(() => report.value === 'profit-and-loss' ? { from: range.value.from, to: range.value.to, compare: compare.value ? 'prior_year' : undefined } : { to: asOf.value })

// "Compare with a year earlier" adds last year's figures, from these books and any history brought in from Clio Accounting.
const compare = useCookie<boolean>('pl-compare', { default: () => false })
interface PlRow { id: string, code: string, name: string, balanceCents: number, priorCents?: number, fromClio?: boolean }
interface PlReport {
  from?: string
  to: string
  income: PlRow[]
  expenses: PlRow[]
  incomeCents: number
  expenseCents: number
  netCents: number
  prior?: { from?: string, to: string, incomeCents: number, expenseCents: number, netCents: number, usesHistory: boolean }
}
const plQuery = computed(() => ({ from: range.value.from, to: range.value.to, ...(compare.value ? { compare: 'prior_year' } : {}) }))
const { data: pl, error: plError, refresh: plRefresh } = await useFetch('/api/accounting/reports/profit-and-loss', { query: plQuery, transform: r => r as unknown as PlReport })
const { data: bs, error: bsError, refresh: bsRefresh } = await useFetch('/api/accounting/reports/balance-sheet', { query: computed(() => ({ to: asOf.value })), transform: r => r as Exclude<typeof r, string> })
// Receivables and payables are not in the cash-basis books; they come from invoices and bills.
const { data: ar, error: arError, refresh: arRefresh } = await useFetch('/api/accounting/reports/receivables', { query: computed(() => ({ to: asOf.value })), transform: r => r as Exclude<typeof r, string> })
const { data: ap, error: apError, refresh: apRefresh } = await useFetch('/api/accounting/reports/payables', { query: computed(() => ({ to: asOf.value })), transform: r => r as Exclude<typeof r, string> })
const { data: tb, error: tbError, refresh: tbRefresh } = await useFetch('/api/accounting/reports/trial-balance', { query: computed(() => ({ to: asOf.value })), transform: r => r as Exclude<typeof r, string> })

// Payees are counted by calendar year: the year the chosen period ends in.
const payeeYear = computed(() => Number(range.value.to.slice(0, 4)))
const { data: payees, error: payeesError, refresh: refreshPayees } = await useFetch('/api/accounting/reports/payees', { query: computed(() => ({ year: payeeYear.value })), transform: r => r as Exclude<typeof r, string> })
/** The report on screen could not be read; shown in its place, never as an empty report. */
const failed = computed(() => ({ 'profit-and-loss': plError, 'balance-sheet': bsError, 'receivables': arError, 'payables': apError, 'trial-balance': tbError, 'payees': payeesError })[report.value].value)
const retry = () => ({ 'profit-and-loss': plRefresh, 'balance-sheet': bsRefresh, 'receivables': arRefresh, 'payables': apRefresh, 'trial-balance': tbRefresh, 'payees': refreshPayees })[report.value]()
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
const shortDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const periodLabel = (from: string | undefined, to: string) => from && from.slice(5) === '01-01' && to.slice(5) === '12-31' && from.slice(0, 4) === to.slice(0, 4)
  ? from.slice(0, 4)
  : `${from ? shortDay.format(new Date(`${from}T00:00:00Z`)) : 'Start'} to ${shortDay.format(new Date(`${to}T00:00:00Z`))}`
/** The difference, with a sign, and the percentage when there was something to compare with. */
const change = (now: number, before: number) => {
  const d = now - before
  const sign = d > 0 ? '+' : d < 0 ? '−' : ''
  const pct = before !== 0 ? ` (${sign}${Math.round(Math.abs(d / before) * 100)}%)` : ''
  return `${sign}${formatCents(Math.abs(d))}${pct}`
}
const registerLink = (id: string) => ({ path: `/accounting/accounts/${id}`, query: report.value === 'profit-and-loss' ? { from: range.value.from, to: range.value.to } : { to: asOf.value } })
</script>

<template>
  <div class="space-y-4 max-w-5xl">
    <div class="flex flex-wrap items-end gap-3">
      <USelect v-model="period" :items="periods" class="w-36" />
      <template v-if="period === 'custom'">
        <UInput v-if="report === 'profit-and-loss'" v-model="customFrom" type="date" aria-label="From" />
        <UInput v-model="customTo" type="date" aria-label="To" />
      </template>
      <UCheckbox v-if="report === 'profit-and-loss'" v-model="compare" label="Compare with a year earlier" class="self-center" />
      <span class="flex-1" />
      <UButton color="neutral" variant="ghost" icon="i-lucide-list" label="Journal" :to="journalUrl" external title="Every entry in the period, for your accountant" />
      <UButton color="neutral" variant="outline" icon="i-lucide-download" label="Export" :to="exportUrl" external />
    </div>

    <UAlert
      v-if="failed"
      color="error"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      title="This report could not be loaded."
      :actions="[{ label: 'Try again', color: 'neutral', variant: 'outline', onClick: () => { retry() } }]"
    />

    <UCard v-else-if="report === 'profit-and-loss' && pl" class="max-w-3xl" :ui="{ body: 'p-0 sm:p-0' }">
      <template #header>
        <div class="flex items-center gap-3">
          <div class="flex-1">
            <h2 class="font-semibold">
              Profit and loss
            </h2>
            <p class="text-sm text-muted">
              {{ date(pl.from) }} to {{ date(pl.to) }} · cash basis
            </p>
          </div>
          <div class="text-right">
            <p class="text-sm text-muted">
              Net income
            </p>
            <p class="text-2xl font-semibold" :class="pl.netCents < 0 ? 'text-error' : 'text-highlighted'">
              {{ money(pl.netCents) }}
            </p>
          </div>
        </div>
      </template>
      <div class="overflow-x-auto"><table class="w-full text-sm" :class="pl.prior ? 'min-w-[40rem]' : ''" data-testid="report-pl">
        <thead v-if="pl.prior">
          <tr class="text-muted">
            <th />
            <th class="px-4 py-2 text-right font-medium">
              {{ periodLabel(pl.from, pl.to) }}
            </th>
            <th class="px-4 py-2 text-right font-medium">
              {{ periodLabel(pl.prior.from, pl.prior.to) }}
            </th>
            <th class="px-4 py-2 text-right font-medium">
              Change
            </th>
          </tr>
        </thead>
        <tbody>
          <template v-for="section in [{ title: 'Income', rows: pl.income, total: pl.incomeCents, prior: pl.prior?.incomeCents }, { title: 'Expenses', rows: pl.expenses, total: pl.expenseCents, prior: pl.prior?.expenseCents }]" :key="section.title">
            <tr class="bg-elevated/50 border-t border-default first:border-t-0">
              <th :colspan="pl.prior ? 4 : 2" class="px-4 py-2 text-left font-medium">
                {{ section.title }}
              </th>
            </tr>
            <tr v-for="a in section.rows" :key="a.id" class="border-t border-default">
              <td class="px-4 py-2">
                <span v-if="a.fromClio" title="A line from Clio Accounting that matches no account here">{{ a.name }} <span class="text-xs text-muted">from Clio</span></span>
                <NuxtLink v-else :to="registerLink(a.id)" class="hover:underline"><span class="tabular-nums text-muted mr-2">{{ a.code }}</span>{{ a.name }}</NuxtLink>
              </td>
              <td class="px-4 py-2 text-right tabular-nums">
                {{ money(a.balanceCents) }}
              </td>
              <template v-if="pl.prior">
                <td class="px-4 py-2 text-right tabular-nums text-muted">
                  {{ money(a.priorCents ?? 0) }}
                </td>
                <td class="px-4 py-2 text-right tabular-nums">
                  {{ change(a.balanceCents, a.priorCents ?? 0) }}
                </td>
              </template>
            </tr>
            <tr class="border-t border-default font-medium">
              <td class="px-4 py-2">
                Total {{ section.title.toLowerCase() }}
              </td>
              <td class="px-4 py-2 text-right tabular-nums">
                {{ money(section.total) }}
              </td>
              <template v-if="pl.prior">
                <td class="px-4 py-2 text-right tabular-nums text-muted">
                  {{ money(section.prior ?? 0) }}
                </td>
                <td class="px-4 py-2 text-right tabular-nums">
                  {{ change(section.total, section.prior ?? 0) }}
                </td>
              </template>
            </tr>
          </template>
          <tr class="border-t border-accented font-semibold">
            <td class="px-4 py-3">
              Net income
            </td>
            <td class="px-4 py-3 text-right tabular-nums" :class="pl.netCents < 0 ? 'text-error' : ''" data-testid="net-income">
              {{ money(pl.netCents) }}
            </td>
            <template v-if="pl.prior">
              <td class="px-4 py-3 text-right tabular-nums text-muted" data-testid="prior-net-income">
                {{ money(pl.prior.netCents) }}
              </td>
              <td class="px-4 py-3 text-right tabular-nums">
                {{ change(pl.netCents, pl.prior.netCents) }}
              </td>
            </template>
          </tr>
        </tbody>
      </table></div>
      <p v-if="pl.prior?.usesHistory" class="px-4 py-3 text-sm text-muted border-t border-default">
        The earlier figures include the profit and loss brought in from Clio Accounting, counted by whole month. They are for comparison and are not in these books.
      </p>
      <p v-else-if="pl.prior" class="px-4 py-3 text-sm text-muted border-t border-default">
        No figures from Clio Accounting cover the earlier period. You can bring in 2026 under Settings > Switch off Clio.
      </p>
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
          <span class="flex items-center gap-1.5 text-sm" :class="bs.balances ? 'text-muted' : 'font-medium text-error'">
            <UIcon :name="bs.balances ? 'i-lucide-circle-check' : 'i-lucide-triangle-alert'" class="size-4" :class="bs.balances ? 'text-success' : ''" />
            {{ bs.balances ? 'In balance' : 'Out of balance' }}
          </span>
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
                <NuxtLink :to="registerLink(a.id)" class="hover:underline"><span class="tabular-nums text-muted mr-2">{{ a.code }}</span>{{ a.name }}</NuxtLink>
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
              <NuxtLink :to="registerLink(a.id)" class="hover:underline"><span class="tabular-nums text-muted mr-2">{{ a.code }}</span>{{ a.name }}</NuxtLink>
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
          <tr class="border-t border-accented font-semibold">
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
          <span class="flex items-center gap-1.5 text-sm" :class="tb.balances ? 'text-muted' : 'font-medium text-error'">
            <UIcon :name="tb.balances ? 'i-lucide-circle-check' : 'i-lucide-triangle-alert'" class="size-4" :class="tb.balances ? 'text-success' : ''" />
            {{ tb.balances ? 'In balance' : 'Out of balance' }}
          </span>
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
              <NuxtLink :to="registerLink(r.id)" class="hover:underline"><span class="tabular-nums text-muted mr-2">{{ r.code }}</span>{{ r.name }}</NuxtLink>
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

    <UCard v-if="report === 'payees' && payees && !failed" class="max-w-3xl" :ui="{ body: 'p-0 sm:p-0' }">
      <template #header>
        <h2 class="font-semibold">
          Payments by payee
        </h2>
        <p class="text-sm text-muted">
          Calendar year {{ payees.year }} · from bank and card lines that name who was paid
        </p>
      </template>
      <div v-if="payees.rows.length" class="overflow-x-auto"><table class="w-full min-w-[36rem] text-sm">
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
      </table></div>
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
