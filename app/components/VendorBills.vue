<script setup lang="ts">
import { formatCents } from '#shared/practice'
import { billState } from '#shared/bills'

/** A vendor's bill history on their contact page. Shown once they have a bill. */
const props = defineProps<{ vendorId: string, isVendor?: boolean }>()
const toast = useToast()
const { data, refresh } = await useFetch('/api/bills', { query: computed(() => ({ status: 'all', vendorId: props.vendorId })) })

const rows = computed(() => data.value?.rows ?? [])
const now = computed(() => data.value?.today ?? today())
const live = computed(() => rows.value.filter(r => r.status !== 'void'))
const owed = computed(() => live.value.filter(r => r.status === 'open').reduce((n, r) => n + r.totalCents - r.paidCents, 0))
const overdue = computed(() => live.value.filter(r => r.status === 'open' && r.dueOn && r.dueOn < now.value).reduce((n, r) => n + r.totalCents - r.paidCents, 0))
const billed = computed(() => live.value.reduce((n, r) => n + r.totalCents, 0))
const paid = computed(() => live.value.reduce((n, r) => n + r.paidCents, 0))
const lastPaid = computed(() => live.value.map(r => r.lastPaidOn).filter((d): d is string => !!d).sort().at(-1) ?? null)

const accounts = computed(() => (data.value?.ledger ?? [])
  .filter(a => !['operating_bank', 'trust_bank', 'client_trust_funds', 'credit_card', 'opening_balances'].includes(a.systemKey ?? '') && (a.type === 'expense' || a.type === 'asset' || a.type === 'liability'))
  .sort((a, b) => Number(b.type === 'expense') - Number(a.type === 'expense') || a.code.localeCompare(b.code))
  .map(a => ({ id: a.id, label: `${a.code} ${a.name}` })))

const advanceId = computed(() => data.value?.ledger.find(a => a.systemKey === 'client_costs_advanced')?.id)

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
  await refresh()
}

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const date = (d: string | null) => d ? day.format(new Date(`${d}T00:00:00Z`)) : ''
</script>

<template>
  <UCard v-if="rows.length || isVendor" :ui="{ body: 'p-0 sm:p-0' }">
    <template #header>
      <div class="flex items-center gap-3">
        <h2 class="font-semibold flex-1">
          Bills from this vendor
        </h2>
        <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-plus" label="New bill" @click="openBill(null)" />
      </div>
    </template>
    <p v-if="!rows.length" class="px-4 py-6 text-muted text-sm">
      No bills from this vendor yet.
    </p>
    <div v-if="rows.length" class="grid grid-cols-2 sm:grid-cols-4 gap-px bg-(--ui-border) border-b border-default">
      <div class="bg-default px-4 py-3">
        <div class="text-xs text-muted">
          Owed now
        </div>
        <div class="font-semibold tabular-nums" :class="overdue ? 'text-error' : ''">
          {{ formatCents(owed) }}
        </div>
        <div v-if="overdue" class="text-xs text-error">
          {{ formatCents(overdue) }} overdue
        </div>
      </div>
      <div class="bg-default px-4 py-3">
        <div class="text-xs text-muted">
          Billed in all
        </div>
        <div class="font-semibold tabular-nums">
          {{ formatCents(billed) }}
        </div>
        <div class="text-xs text-muted">
          {{ live.length === 1 ? '1 bill' : `${live.length} bills` }}
        </div>
      </div>
      <div class="bg-default px-4 py-3">
        <div class="text-xs text-muted">
          Paid in all
        </div>
        <div class="font-semibold tabular-nums">
          {{ formatCents(paid) }}
        </div>
      </div>
      <div class="bg-default px-4 py-3">
        <div class="text-xs text-muted">
          Last paid
        </div>
        <div class="font-semibold">
          {{ lastPaid ? date(lastPaid) : 'Not yet' }}
        </div>
      </div>
    </div>
    <div v-if="rows.length" class="overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="text-left text-xs text-muted uppercase tracking-wide border-b border-default">
            <th class="py-2 px-4 font-medium">
              Dated
            </th>
            <th class="py-2 pr-4 font-medium">
              Their number
            </th>
            <th class="py-2 pr-4 font-medium">
              For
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
            <td class="py-2.5 px-4 whitespace-nowrap">
              {{ date(r.billedOn) }}
            </td>
            <td class="py-2.5 pr-4">
              {{ r.number }}
            </td>
            <td class="py-2.5 pr-4 max-w-56">
              <div class="truncate">
                {{ r.accounts }}
              </div>
              <div v-if="r.onMatter" class="text-xs text-muted">
                <UIcon name="i-lucide-briefcase" class="align-text-bottom" /> Includes a client cost
              </div>
            </td>
            <td class="py-2.5 pr-4 whitespace-nowrap">
              {{ date(r.dueOn) }}
            </td>
            <td class="py-2.5 pr-4">
              <UBadge :color="billState(r, now).color" variant="subtle" size="sm" :label="billState(r, now).label" />
              <div v-if="r.lastPaidOn" class="text-xs text-muted whitespace-nowrap">
                Paid {{ date(r.lastPaidOn) }}
              </div>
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

    <BillModal
      v-model:open="modalOpen" :bill-id="current" :today="now" :paying="paying" :vendor-id="vendorId" :accounts="accounts" :advance-account-id="advanceId"
      :vendors="data?.payees ?? []" :matters="data?.matters ?? []" :sources="data?.sources ?? []" @done="done"
    />
  </UCard>
</template>
