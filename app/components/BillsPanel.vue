<script setup lang="ts">
import { formatCents } from '#shared/practice'
import { billState } from '#shared/bills'

/** Accounts payable: what the firm owes vendors, what is due, and what each vendor has been paid. */
const emit = defineEmits<{ changed: [] }>()
const toast = useToast()

const view = ref<'open' | 'paid' | 'all' | 'vendors'>('open')
const status = computed(() => view.value === 'vendors' ? 'open' : view.value)
const { data, refresh } = await useFetch('/api/bills', { query: computed(() => ({ status: status.value })) })
const year = ref(Number(today().slice(0, 4)))
const { data: vendors, refresh: refreshVendors } = await useFetch('/api/bills/vendors', { query: computed(() => ({ year: year.value })) })

// A bill is for something, never for a bank account or trust money.
const accounts = computed(() => (data.value?.ledger ?? [])
  .filter(a => !['operating_bank', 'trust_bank', 'client_trust_funds', 'credit_card', 'opening_balances'].includes(a.systemKey ?? '') && (a.type === 'expense' || a.type === 'asset' || a.type === 'liability'))
  .sort((a, b) => Number(b.type === 'expense') - Number(a.type === 'expense') || a.code.localeCompare(b.code))
  .map(a => ({ id: a.id, label: `${a.code} ${a.name}` })))

const advanceId = computed(() => data.value?.ledger.find(a => a.systemKey === 'client_costs_advanced')?.id)

const q = ref('')
const rows = computed(() => {
  const s = q.value.trim().toLowerCase()
  return (data.value?.rows ?? []).filter(r => !s || `${r.vendor} ${r.number ?? ''} ${r.memo ?? ''} ${r.accounts ?? ''}`.toLowerCase().includes(s))
})
const now = computed(() => data.value?.today ?? today())

const modalOpen = ref(false)
const current = ref<string | null>(null)
const paying = ref(false)
function openBill(id: string | null, pay = false) {
  current.value = id
  paying.value = pay
  modalOpen.value = true
}
async function done(message: string) {
  toast.add({ title: message, color: 'success' })
  await Promise.all([refresh(), refreshVendors()])
  emit('changed')
}
defineExpose({ add: () => openBill(null) })

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const date = (d: string | null) => d ? day.format(new Date(`${d}T00:00:00Z`)) : ''
const t = computed(() => data.value?.totals)
const count = (n: number, one: string, many: string) => n === 1 ? `1 ${one}` : `${n} ${many}`
</script>

<template>
  <div class="space-y-4">
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div class="rounded-lg border border-default px-4 py-3">
        <div class="text-xs text-muted">
          Owed to vendors
        </div>
        <div class="text-xl font-semibold tabular-nums">
          {{ formatCents(t?.openCents ?? 0) }}
        </div>
        <div class="text-xs text-muted">
          {{ count(t?.openCount ?? 0, 'unpaid bill', 'unpaid bills') }}
        </div>
      </div>
      <div class="rounded-lg border px-4 py-3" :class="t?.overdueCents ? 'border-error/40' : 'border-default'">
        <div class="text-xs text-muted">
          Overdue
        </div>
        <div class="text-xl font-semibold tabular-nums" :class="t?.overdueCents ? 'text-error' : ''">
          {{ formatCents(t?.overdueCents ?? 0) }}
        </div>
        <div class="text-xs text-muted">
          {{ count(t?.overdueCount ?? 0, 'bill', 'bills') }} past due
        </div>
      </div>
      <div class="rounded-lg border border-default px-4 py-3">
        <div class="text-xs text-muted">
          Due in the next 7 days
        </div>
        <div class="text-xl font-semibold tabular-nums">
          {{ formatCents(t?.soonCents ?? 0) }}
        </div>
        <div class="text-xs text-muted">
          {{ count(t?.soonCount ?? 0, 'bill', 'bills') }}
        </div>
      </div>
      <div class="rounded-lg border border-default px-4 py-3">
        <div class="text-xs text-muted">
          Paid on bills this year
        </div>
        <div class="text-xl font-semibold tabular-nums">
          {{ formatCents(t?.paidYearCents ?? 0) }}
        </div>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <UTabs v-model="view" :items="[{ label: 'Unpaid', value: 'open' }, { label: 'Paid', value: 'paid' }, { label: 'All', value: 'all' }, { label: 'Vendors', value: 'vendors' }]" :content="false" size="sm" />
      <span class="flex-1" />
      <UInput v-if="view !== 'vendors'" v-model="q" icon="i-lucide-search" placeholder="Search bills" size="sm" class="w-56" />
      <div v-else class="flex items-center gap-1">
        <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-chevron-left" aria-label="Earlier year" @click="year--" />
        <span class="text-sm tabular-nums w-10 text-center">{{ year }}</span>
        <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-chevron-right" aria-label="Later year" @click="year++" />
      </div>
      <UButton icon="i-lucide-plus" label="New bill" @click="openBill(null)" />
    </div>

    <UCard v-if="view !== 'vendors'" :ui="{ body: 'p-0 sm:p-0' }">
      <div v-if="rows.length" class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-left text-xs text-muted uppercase tracking-wide border-b border-default">
              <th class="py-2 px-4 font-medium">
                Vendor
              </th>
              <th class="py-2 pr-4 font-medium">
                For
              </th>
              <th class="py-2 pr-4 font-medium">
                Dated
              </th>
              <th class="py-2 pr-4 font-medium">
                Due
              </th>
              <th class="py-2 pr-4 font-medium">
                Status
              </th>
              <th class="py-2 pr-4 font-medium text-right">
                Total
              </th>
              <th class="py-2 pr-4 font-medium text-right">
                Owed
              </th>
              <th class="py-2 pr-4" />
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-for="r in rows" :key="r.id" class="hover:bg-elevated/50 cursor-pointer" :class="r.status === 'void' ? 'text-muted' : ''" @click="openBill(r.id)">
              <td class="py-2.5 px-4">
                <div class="font-medium text-highlighted">
                  {{ r.vendor }}
                </div>
                <div v-if="r.number" class="text-xs text-muted">
                  No. {{ r.number }}
                </div>
              </td>
              <td class="py-2.5 pr-4 max-w-64">
                <div class="truncate">
                  {{ r.accounts }}
                </div>
                <div v-if="r.onMatter" class="text-xs text-muted">
                  <UIcon name="i-lucide-briefcase" class="align-text-bottom" /> Includes a client cost
                </div>
              </td>
              <td class="py-2.5 pr-4 whitespace-nowrap">
                {{ date(r.billedOn) }}
              </td>
              <td class="py-2.5 pr-4 whitespace-nowrap">
                {{ date(r.dueOn) }}
              </td>
              <td class="py-2.5 pr-4">
                <UBadge :color="billState(r, now).color" variant="subtle" size="sm" :label="billState(r, now).label" />
              </td>
              <td class="py-2.5 pr-4 text-right tabular-nums">
                {{ formatCents(r.totalCents) }}
              </td>
              <td class="py-2.5 pr-4 text-right tabular-nums" :class="r.status === 'open' ? 'font-medium text-highlighted' : ''">
                {{ r.status === 'open' ? formatCents(r.totalCents - r.paidCents) : '' }}
              </td>
              <td class="py-2.5 pr-4 text-right">
                <UButton v-if="r.status === 'open'" size="xs" color="neutral" variant="outline" label="Pay" @click.stop="openBill(r.id, true)" />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="flex flex-col items-center text-center gap-2 py-16 px-4">
        <UIcon :name="view === 'open' ? 'i-lucide-circle-check' : 'i-lucide-inbox'" class="size-9" :class="view === 'open' ? 'text-success' : 'text-muted'" />
        <p class="font-medium">
          {{ q ? 'No bills match that search.' : view === 'open' ? 'Nothing is owed to vendors.' : 'No bills here yet.' }}
        </p>
        <p v-if="!q && view === 'open'" class="text-muted text-sm max-w-md">
          Enter a bill when it arrives. It shows here until it is paid, and when the payment appears on the Bank tab it is offered there to record in one click.
        </p>
      </div>
    </UCard>

    <UCard v-else :ui="{ body: 'p-0 sm:p-0' }">
      <div v-if="vendors?.rows.length" class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-left text-xs text-muted uppercase tracking-wide border-b border-default">
              <th class="py-2 px-4 font-medium">
                Vendor
              </th>
              <th class="py-2 pr-4 font-medium text-right">
                Bills
              </th>
              <th class="py-2 pr-4 font-medium text-right">
                Billed in {{ vendors.year }}
              </th>
              <th class="py-2 pr-4 font-medium text-right">
                Paid in {{ vendors.year }}
              </th>
              <th class="py-2 pr-4 font-medium text-right">
                Owed now
              </th>
              <th class="py-2 pr-4 font-medium">
                Last paid
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-for="v in vendors.rows" :key="v.id">
              <td class="py-2.5 px-4">
                <NuxtLink :to="`/contacts/${v.id}`" class="font-medium text-highlighted hover:underline">{{ v.name }}</NuxtLink>
                <UBadge v-if="v.vendor1099" color="neutral" variant="outline" size="sm" label="1099" class="ml-2" />
              </td>
              <td class="py-2.5 pr-4 text-right tabular-nums">
                {{ v.bills }}
              </td>
              <td class="py-2.5 pr-4 text-right tabular-nums">
                {{ formatCents(v.billedCents) }}
              </td>
              <td class="py-2.5 pr-4 text-right tabular-nums">
                {{ formatCents(v.paidCents) }}
              </td>
              <td class="py-2.5 pr-4 text-right tabular-nums">
                <span :class="v.overdueCents ? 'text-error font-medium' : ''">{{ formatCents(v.openCents) }}</span>
                <div v-if="v.overdueCents" class="text-xs text-error">
                  {{ formatCents(v.overdueCents) }} overdue
                </div>
              </td>
              <td class="py-2.5 pr-4 whitespace-nowrap">
                {{ date(v.lastPaid) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="text-sm text-muted py-12 text-center">
        Vendors appear here once you enter a bill from them.
      </p>
    </UCard>

    <BillModal
      v-model:open="modalOpen" :bill-id="current" :today="now" :paying="paying" :accounts="accounts" :advance-account-id="advanceId"
      :vendors="data?.payees ?? []" :matters="data?.matters ?? []" :sources="data?.sources ?? []" @done="done"
    />
  </div>
</template>
