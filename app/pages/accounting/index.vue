<script setup lang="ts">
import { formatCents } from '#shared/practice'

definePageMeta({ area: 'accounting' })

const { data } = await useFetch('/api/accounting')
const TYPE: Record<string, string> = { asset: 'Asset', liability: 'Liability', equity: 'Equity', income: 'Income', expense: 'Expense' }
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string) => day.format(new Date(`${d}T00:00:00Z`))
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <UDashboardNavbar title="Accounting" />
    </template>
    <template #body>
      <UAlert
        color="info"
        variant="subtle"
        icon="i-lucide-info"
        title="The books are just getting started."
        description="Trust deposits, payments out of trust and invoice payments are entered here by themselves. Bank feeds, bills, expenses and reports come in later steps."
      />
      <div class="grid gap-6 xl:grid-cols-2">
        <UCard :ui="{ body: 'p-0 sm:p-0' }">
          <template #header>
            <h2 class="font-semibold">
              Accounts
            </h2>
          </template>
          <table class="w-full text-sm">
            <thead class="bg-elevated/50 text-muted">
              <tr>
                <th class="px-4 py-2 text-left font-medium">
                  Account
                </th>
                <th class="px-4 py-2 text-left font-medium">
                  Type
                </th>
                <th class="px-4 py-2 text-right font-medium">
                  Balance
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-for="a in data?.accounts ?? []" :key="a.id">
                <td class="px-4 py-2">
                  <span class="font-mono text-muted mr-2">{{ a.code }}</span>{{ a.name }}
                </td>
                <td class="px-4 py-2 text-muted">
                  {{ TYPE[a.type] }}
                </td>
                <td class="px-4 py-2 text-right tabular-nums font-medium">
                  {{ formatCents(a.balanceCents) }}
                </td>
              </tr>
            </tbody>
          </table>
          <template #footer>
            <div class="flex items-center gap-2 text-sm">
              <UBadge :color="data?.debitCents === data?.creditCents ? 'success' : 'error'" variant="subtle" :label="data?.debitCents === data?.creditCents ? 'In balance' : 'Out of balance'" />
              <span class="text-muted">Total debits {{ formatCents(data?.debitCents ?? 0) }}, total credits {{ formatCents(data?.creditCents ?? 0) }}.</span>
            </div>
          </template>
        </UCard>

        <UCard :ui="{ body: 'p-0 sm:p-0' }">
          <template #header>
            <h2 class="font-semibold">
              Latest entries
            </h2>
          </template>
          <ul v-if="data?.entries.length" class="divide-y divide-default text-sm">
            <li v-for="e in data.entries" :key="e.id" class="px-4 py-3">
              <div class="flex items-baseline gap-3">
                <span class="text-muted whitespace-nowrap">{{ date(e.date) }}</span>
                <span class="font-medium">{{ e.memo }}</span>
                <UBadge v-if="e.reversesId" color="neutral" variant="subtle" size="sm" label="Reversal" />
              </div>
              <div v-for="(l, i) in e.lines" :key="i" class="flex gap-3 text-muted" :class="{ 'pl-6': l.creditCents > 0 }">
                <span class="flex-1">{{ l.account }}</span>
                <span class="w-24 text-right tabular-nums">{{ l.debitCents ? formatCents(l.debitCents) : '' }}</span>
                <span class="w-24 text-right tabular-nums">{{ l.creditCents ? formatCents(l.creditCents) : '' }}</span>
              </div>
            </li>
          </ul>
          <p v-else class="px-4 py-6 text-sm text-muted">
            Nothing has been entered in the books yet.
          </p>
        </UCard>
      </div>
    </template>
  </UDashboardPanel>
</template>
