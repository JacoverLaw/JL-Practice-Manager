<script setup lang="ts">
import { formatCents } from '#shared/practice'
import { billState, WAITING_DAYS } from '#shared/bills'
import { formatForeign } from '#shared/currency'

/** Accounts payable: expenses not paid yet, ones marked paid that the bank has not shown, and what each vendor has been paid. */
const emit = defineEmits<{ changed: [] }>()
const toast = useToast()

const view = ref<'open' | 'waiting' | 'paid' | 'all' | 'vendors'>('open')
const status = computed(() => view.value === 'vendors' ? 'open' : view.value)
const { data, refresh } = await useFetch('/api/bills', { query: computed(() => ({ status: status.value })) })
const year = ref(Number(today().slice(0, 4)))
const { data: vendors, refresh: refreshVendors } = await useFetch('/api/bills/vendors', { query: computed(() => ({ year: year.value })) })

const q = ref('')
const rows = computed(() => {
  const s = q.value.trim().toLowerCase()
  return (data.value?.rows ?? []).filter(r => !s || `${r.vendor} ${r.number ?? ''} ${r.memo ?? ''} ${r.accounts ?? ''} ${r.descriptions ?? ''} ${r.matters ?? ''}`.toLowerCase().includes(s))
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
  await Promise.all([refresh(), refreshVendors(), refreshClio()])
  emit('changed')
}
defineExpose({ add: () => openBill(null) })

// Costs copied from Clio that may still be owed; the button shows only while there are some.
const { data: clioCosts, refresh: refreshClio } = await useFetch('/api/bills/clio-costs')
const clioOpen = ref(false)

// Ticking several unpaid expenses to pay them with one payment.
const picked = ref<string[]>([])
const canPick = computed(() => view.value === 'open' || view.value === 'waiting' || view.value === 'all')
const pickable = computed(() => rows.value.filter(r => r.status === 'open'))
const pickedRows = computed(() => pickable.value.filter(r => picked.value.includes(r.id)))
const pickedCents = computed(() => pickedRows.value.reduce((n, r) => n + r.totalCents - r.paidCents, 0))
const pickedVendors = computed(() => new Set(pickedRows.value.map(r => r.vendorId)).size)
const allPicked = computed(() => pickable.value.length > 0 && pickable.value.every(r => picked.value.includes(r.id)))
const togglePick = (id: string) => picked.value = picked.value.includes(id) ? picked.value.filter(x => x !== id) : [...picked.value, id]
const toggleAll = () => picked.value = allPicked.value ? [] : pickable.value.map(r => r.id)
/** Ticks every unpaid expense from the same vendor as this one. */
const pickVendor = (vendorId: string) => picked.value = [...new Set([...picked.value, ...pickable.value.filter(r => r.vendorId === vendorId).map(r => r.id)])]
watch(view, () => picked.value = [])
const payManyOpen = ref(false)
async function paidMany(message: string) {
  picked.value = []
  await done(message)
}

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
          {{ count(t?.openCount ?? 0, 'unpaid expense', 'unpaid expenses') }}<template v-if="t?.soonCount">, {{ formatCents(t.soonCents) }} due this week</template>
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
          {{ count(t?.overdueCount ?? 0, 'expense', 'expenses') }} past due
        </div>
      </div>
      <button type="button" class="rounded-lg border px-4 py-3 text-left hover:bg-elevated/50" :class="t?.staleCount ? 'border-warning/50' : 'border-default'" @click="view = 'waiting'">
        <div class="text-xs text-muted">
          Paid, waiting for the bank
        </div>
        <div class="text-xl font-semibold tabular-nums">
          {{ formatCents(t?.waitingCents ?? 0) }}
        </div>
        <div class="text-xs" :class="t?.staleCount ? 'text-warning' : 'text-muted'">
          {{ t?.staleCount ? `${count(t.staleCount, 'expense', 'expenses')} not at the bank after ${WAITING_DAYS} days` : count(t?.waitingCount ?? 0, 'expense', 'expenses') }}
        </div>
      </button>
      <div class="rounded-lg border border-default px-4 py-3">
        <div class="text-xs text-muted">
          Paid to vendors this year
        </div>
        <div class="text-xl font-semibold tabular-nums">
          {{ formatCents(t?.paidYearCents ?? 0) }}
        </div>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <UTabs v-model="view" :items="[{ label: 'Unpaid', value: 'open' }, { label: `Waiting for the bank${t?.waitingCount ? ` (${t.waitingCount})` : ''}`, value: 'waiting' }, { label: 'Paid', value: 'paid' }, { label: 'All', value: 'all' }, { label: 'Vendors', value: 'vendors' }]" :content="false" size="sm" />
      <span class="flex-1" />
      <UInput v-if="view !== 'vendors'" v-model="q" icon="i-lucide-search" placeholder="Search expenses" size="sm" class="w-56" />
      <div v-else class="flex items-center gap-1">
        <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-chevron-left" aria-label="Earlier year" @click="year--" />
        <span class="text-sm tabular-nums w-10 text-center">{{ year }}</span>
        <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-chevron-right" aria-label="Later year" @click="year++" />
      </div>
      <UButton v-if="clioCosts?.rows.length" color="neutral" variant="outline" icon="i-lucide-list-checks" label="Add from Clio costs" @click="clioOpen = true" />
      <UButton icon="i-lucide-plus" label="New expense" @click="openBill(null)" />
    </div>

    <div v-if="canPick && pickedRows.length" class="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2 text-sm">
      <span class="font-medium">{{ count(pickedRows.length, 'expense', 'expenses') }} ticked</span>
      <span class="text-muted">· {{ formatCents(pickedCents) }} owed{{ pickedVendors > 1 ? ` to ${pickedVendors} vendors` : ` to ${pickedRows[0]!.vendor}` }}</span>
      <span class="flex-1" />
      <UButton v-if="pickedVendors === 1" color="neutral" variant="ghost" size="xs" :label="`Tick all from ${pickedRows[0]!.vendor}`" @click="pickVendor(pickedRows[0]!.vendorId)" />
      <UButton color="neutral" variant="ghost" size="xs" label="Clear" @click="picked = []" />
      <UButton size="sm" icon="i-lucide-banknote" :label="pickedRows.length === 1 ? 'Pay it' : `Pay ${pickedRows.length} at once`" @click="pickedRows.length === 1 ? openBill(pickedRows[0]!.id, true) : payManyOpen = true" />
    </div>

    <UCard v-if="view !== 'vendors'" :ui="{ body: 'p-0 sm:p-0' }">
      <div v-if="rows.length" class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-left text-xs text-muted uppercase tracking-wide border-b border-default">
              <th v-if="canPick" class="py-2 pl-4 w-8">
                <UCheckbox :model-value="allPicked" :disabled="!pickable.length" aria-label="Tick every unpaid expense" @update:model-value="toggleAll" />
              </th>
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
                {{ view === 'waiting' ? 'Paid' : 'Due' }}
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
            <tr v-for="r in rows" :key="r.id" class="hover:bg-elevated/50 cursor-pointer" :class="[r.status === 'void' ? 'text-muted' : '', picked.includes(r.id) ? 'bg-primary/5' : '']" @click="openBill(r.id)">
              <td v-if="canPick" class="py-2.5 pl-4 w-8" @click.stop>
                <UCheckbox v-if="r.status === 'open'" :model-value="picked.includes(r.id)" :aria-label="`Tick the expense from ${r.vendor}${r.number ? ` No. ${r.number}` : ''}`" @update:model-value="togglePick(r.id)" />
              </td>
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
                  {{ r.descriptions || r.accounts }}
                </div>
                <div v-if="r.matters" class="text-xs text-muted truncate">
                  <UIcon name="i-lucide-briefcase" class="align-text-bottom" /> {{ r.matters }}
                </div>
              </td>
              <td class="py-2.5 pr-4 whitespace-nowrap">
                {{ date(r.billedOn) }}
              </td>
              <td class="py-2.5 pr-4 whitespace-nowrap">
                <template v-if="r.markedPaidOn && r.status === 'open'">
                  Paid {{ date(r.markedPaidOn) }}
                </template>
                <template v-else>
                  {{ date(r.dueOn) }}
                </template>
              </td>
              <td class="py-2.5 pr-4">
                <UBadge :color="billState(r, now).color" variant="subtle" size="sm" :label="billState(r, now).label" />
              </td>
              <td class="py-2.5 pr-4 text-right tabular-nums">
                {{ r.currency !== 'USD' && r.paidCents === 0 && r.status === 'open' ? '≈ ' : '' }}{{ formatCents(r.totalCents) }}
                <span v-if="r.currency !== 'USD' && r.foreignTotal" class="block text-xs text-muted" :title="r.rate ? `1 ${r.currency} = $${Number(r.rate)}` : undefined">{{ formatForeign(r.foreignTotal, r.currency) }}</span>
              </td>
              <td class="py-2.5 pr-4 text-right tabular-nums" :class="r.status === 'open' ? 'font-medium text-highlighted' : ''">
                {{ r.status === 'open' ? formatCents(r.totalCents - r.paidCents) : '' }}
              </td>
              <td class="py-2.5 pr-4 text-right">
                <UButton v-if="r.status === 'open' && !r.markedPaidOn" size="xs" color="neutral" variant="outline" label="Pay" @click.stop="openBill(r.id, true)" />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="flex flex-col items-center text-center gap-2 py-16 px-4">
        <UIcon :name="view === 'open' ? 'i-lucide-circle-check' : 'i-lucide-inbox'" class="size-9" :class="view === 'open' ? 'text-success' : 'text-muted'" />
        <p class="font-medium">
          {{ q ? 'No expenses match that search.' : view === 'open' ? 'Nothing is owed to vendors.' : view === 'waiting' ? 'Nothing is waiting for the bank.' : 'No expenses here yet.' }}
        </p>
        <p v-if="!q && view === 'waiting'" class="text-muted text-sm max-w-md">
          An expense marked Paid from a bank account or card waits here until its line on the Bank tab is matched. Only then does it go into the books.
        </p>
        <p v-if="!q && view === 'open'" class="text-muted text-sm max-w-md">
          Add an expense as Not paid yet when an invoice arrives. It shows here until it is paid, and when the payment appears on the Bank tab it is offered there to record in one click.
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
                Expenses
              </th>
              <th class="py-2 pr-4 font-medium text-right">
                Dated in {{ vendors.year }}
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
        Vendors appear here once you add an expense paid to them.
      </p>
    </UCard>

    <ExpenseModal v-model:open="modalOpen" :bill-id="current" :paying="paying" start="firm" @done="done" />
    <ClioCostsModal v-model:open="clioOpen" :costs="clioCosts?.rows ?? []" @done="done" />
    <PayBillsModal v-model:open="payManyOpen" :bill-ids="pickedRows.map(r => r.id)" @done="paidMany" />
  </div>
</template>
