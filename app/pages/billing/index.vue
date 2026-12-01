<script setup lang="ts">
import { formatCents } from '#shared/practice'
import { formatHours } from '#shared/time'
import { invoiceState } from '#shared/billing'

definePageMeta({ area: 'billing' })

const toast = useToast()
const tab = ref<'ready' | 'invoices'>('ready')
const filter = ref<'all' | 'draft' | 'open' | 'paid' | 'void'>('all')

const { data: ready, refresh: refreshReady } = await useFetch('/api/billing/unbilled')
const { data: list, refresh: refreshList } = await useFetch('/api/invoices', { query: computed(() => ({ status: filter.value })) })

const starting = ref<string | null>(null)
async function start(matterId: string) {
  starting.value = matterId
  try {
    const inv = await $fetch('/api/invoices', { method: 'POST', body: { matterId } })
    await navigateTo(`/billing/${inv.id}`)
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not start the invoice', color: 'error' })
    await Promise.all([refreshReady(), refreshList()])
  }
  finally {
    starting.value = null
  }
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string | null) => d ? day.format(new Date(`${d}T00:00:00Z`)) : ''
const now = today()
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <UDashboardNavbar title="Billing">
        <template #right>
          <UTabs
            v-model="tab"
            :items="[{ label: `Ready to bill (${ready?.rows.length ?? 0})`, value: 'ready' }, { label: 'Invoices', value: 'invoices' }]"
            :content="false"
            size="xs"
          />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <template v-if="tab === 'ready'">
        <div class="flex items-baseline gap-3 mb-4">
          <span class="text-2xl font-semibold tabular-nums">{{ formatCents(ready?.totalCents ?? 0) }}</span>
          <span class="text-muted">unbilled across {{ ready?.rows.length ?? 0 }} {{ ready?.rows.length === 1 ? 'matter' : 'matters' }}</span>
        </div>
        <UCard v-if="ready?.rows.length" :ui="{ body: 'p-0 sm:p-0' }">
          <table class="w-full text-sm">
            <thead class="text-left text-muted border-b border-default">
              <tr>
                <th class="px-4 py-2.5 font-medium">
                  Matter
                </th>
                <th class="px-4 py-2.5 font-medium text-right">
                  Hours
                </th>
                <th class="px-4 py-2.5 font-medium text-right">
                  Fees
                </th>
                <th class="px-4 py-2.5 font-medium text-right">
                  Expenses
                </th>
                <th class="px-4 py-2.5 font-medium text-right">
                  Total
                </th>
                <th class="px-4 py-2.5 font-medium">
                  Oldest
                </th>
                <th class="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-for="r in ready.rows" :key="r.matterId">
                <td class="px-4 py-2.5">
                  <NuxtLink :to="`/matters/${r.matterId}`" class="font-medium text-highlighted hover:underline">{{ r.title }}</NuxtLink>
                  <div class="text-xs text-muted">
                    <span class="font-mono">{{ r.number }}</span> · {{ r.clientName }}
                  </div>
                </td>
                <td class="px-4 py-2.5 text-right tabular-nums">
                  {{ r.minutes ? formatHours(r.minutes) : '' }}
                </td>
                <td class="px-4 py-2.5 text-right tabular-nums">
                  {{ r.timeCents + r.flatFeeCents ? formatCents(r.timeCents + r.flatFeeCents) : '' }}
                  <div v-if="r.flatFeeCents" class="text-xs text-muted">
                    flat fee
                  </div>
                </td>
                <td class="px-4 py-2.5 text-right tabular-nums">
                  {{ r.expenseCents ? formatCents(r.expenseCents) : '' }}
                </td>
                <td class="px-4 py-2.5 text-right tabular-nums font-medium text-highlighted">
                  {{ formatCents(r.totalCents) }}
                </td>
                <td class="px-4 py-2.5 text-muted whitespace-nowrap">
                  {{ date(r.oldest) }}
                </td>
                <td class="px-4 py-2.5 text-right whitespace-nowrap">
                  <UButton v-if="r.draftId" color="neutral" variant="outline" size="xs" label="Open draft" :to="`/billing/${r.draftId}`" />
                  <UButton v-else size="xs" label="Start invoice" :loading="starting === r.matterId" @click="start(r.matterId)" />
                </td>
              </tr>
            </tbody>
          </table>
        </UCard>
        <div v-else class="flex flex-col items-center text-center gap-2 py-20">
          <UIcon name="i-lucide-circle-check" class="size-9 text-success" />
          <p class="font-medium">
            Nothing is waiting to be billed.
          </p>
          <p class="text-muted text-sm max-w-sm">
            Billable time and expenses appear here as you record them. Work already billed in Clio is left out.
          </p>
        </div>
      </template>

      <template v-else>
        <div class="flex flex-wrap items-center gap-4 mb-4">
          <UTabs
            v-model="filter"
            :items="[{ label: 'All', value: 'all' }, { label: 'Drafts', value: 'draft' }, { label: 'Unpaid', value: 'open' }, { label: 'Paid', value: 'paid' }, { label: 'Void', value: 'void' }]"
            :content="false"
            size="xs"
          />
          <span class="ml-auto text-sm text-muted">
            Outstanding <span class="font-medium text-highlighted tabular-nums">{{ formatCents(list?.totals.outstandingCents ?? 0) }}</span>
          </span>
        </div>
        <UCard v-if="list?.rows.length" :ui="{ body: 'p-0 sm:p-0' }">
          <table class="w-full text-sm">
            <thead class="text-left text-muted border-b border-default">
              <tr>
                <th class="px-4 py-2.5 font-medium">
                  Invoice
                </th>
                <th class="px-4 py-2.5 font-medium">
                  Matter
                </th>
                <th class="px-4 py-2.5 font-medium">
                  Date
                </th>
                <th class="px-4 py-2.5 font-medium">
                  Due
                </th>
                <th class="px-4 py-2.5 font-medium text-right">
                  Total
                </th>
                <th class="px-4 py-2.5 font-medium text-right">
                  Balance
                </th>
                <th class="px-4 py-2.5 font-medium">
                  Status
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-for="r in list.rows" :key="r.id" class="hover:bg-elevated/50 cursor-pointer" @click="navigateTo(`/billing/${r.id}`)">
                <td class="px-4 py-2.5 font-mono">
                  <NuxtLink :to="`/billing/${r.id}`" class="hover:underline">{{ r.number ?? 'Draft' }}</NuxtLink>
                </td>
                <td class="px-4 py-2.5">
                  <span class="font-medium text-highlighted">{{ r.matterTitle }}</span>
                  <div class="text-xs text-muted">
                    {{ r.clientName }}
                  </div>
                </td>
                <td class="px-4 py-2.5 whitespace-nowrap">
                  {{ date(r.issuedOn) }}
                </td>
                <td class="px-4 py-2.5 whitespace-nowrap">
                  {{ date(r.dueOn) }}
                </td>
                <td class="px-4 py-2.5 text-right tabular-nums">
                  {{ formatCents(r.totalCents) }}
                </td>
                <td class="px-4 py-2.5 text-right tabular-nums">
                  {{ r.status === 'issued' ? formatCents(r.totalCents - r.paidCents) : '' }}
                </td>
                <td class="px-4 py-2.5">
                  <UBadge :color="invoiceState(r, now).color" variant="subtle" :label="invoiceState(r, now).label" />
                </td>
              </tr>
            </tbody>
          </table>
        </UCard>
        <p v-else class="text-muted py-16 text-center">
          No invoices here yet.
        </p>
      </template>
    </template>
  </UDashboardPanel>
</template>
