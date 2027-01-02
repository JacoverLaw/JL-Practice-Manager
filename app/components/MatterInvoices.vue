<script setup lang="ts">
import { formatCents } from '#shared/practice'
import { invoiceState } from '#shared/billing'

/** One matter's invoices, with what each still owes. */
const props = defineProps<{ matterId: string }>()
const { data, refresh } = await useFetch('/api/invoices', { query: computed(() => ({ matterId: props.matterId })) })

const rows = computed(() => data.value?.rows ?? [])
const live = computed(() => rows.value.filter(r => r.status === 'issued' || r.status === 'paid'))
const totals = computed(() => ({
  billed: live.value.reduce((n, r) => n + r.totalCents, 0),
  paid: live.value.reduce((n, r) => n + r.paidCents, 0)
}))
const now = today()
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const date = (d: string | null) => d ? day.format(new Date(`${d}T00:00:00Z`)) : ''
</script>

<template>
  <div>
    <div v-if="rows.length" class="overflow-x-auto rounded-lg border border-default">
      <table class="w-full text-sm">
        <thead>
          <tr class="text-left text-muted bg-elevated/50 border-b border-default">
            <th class="py-2 px-3 font-medium">
              Invoice
            </th>
            <th class="py-2 px-3 font-medium">
              Issued
            </th>
            <th class="py-2 px-3 font-medium">
              Due
            </th>
            <th class="py-2 px-3 font-medium">
              Status
            </th>
            <th class="py-2 px-3 font-medium text-right">
              Total
            </th>
            <th class="py-2 px-3 font-medium text-right">
              Paid
            </th>
            <th class="py-2 px-3 font-medium text-right">
              Balance
            </th>
          </tr>
        </thead>
        <tbody class="divide-y divide-default">
          <tr v-for="r in rows" :key="r.id" class="hover:bg-elevated/50 cursor-pointer" :class="r.status === 'void' ? 'text-muted' : ''" @click="navigateTo(`/billing/${r.id}`)">
            <td class="py-2.5 px-3">
              <NuxtLink :to="`/billing/${r.id}`" class="tabular-nums text-highlighted hover:underline" @click.stop>{{ r.number ?? 'Draft' }}</NuxtLink>
            </td>
            <td class="py-2.5 px-3 whitespace-nowrap">
              {{ date(r.issuedOn) }}
            </td>
            <td class="py-2.5 px-3 whitespace-nowrap">
              {{ date(r.dueOn) }}
            </td>
            <td class="py-2.5 px-3">
              <UBadge :color="invoiceState(r, now).color" variant="subtle" size="sm" :label="invoiceState(r, now).label" />
            </td>
            <td class="py-2.5 px-3 text-right tabular-nums">
              {{ formatCents(r.totalCents) }}
            </td>
            <td class="py-2.5 px-3 text-right tabular-nums">
              {{ r.status === 'draft' || r.status === 'void' ? '' : formatCents(r.paidCents) }}
            </td>
            <td class="py-2.5 px-3 text-right tabular-nums" :class="r.status === 'issued' ? 'font-medium text-highlighted' : ''">
              {{ r.status === 'issued' ? formatCents(r.totalCents - r.paidCents) : '' }}
            </td>
          </tr>
        </tbody>
        <tfoot v-if="live.length > 1">
          <tr class="border-t border-default font-medium">
            <td colspan="4" class="py-2.5 px-3 text-muted">
              {{ live.length }} invoices issued
            </td>
            <td class="py-2.5 px-3 text-right tabular-nums">
              {{ formatCents(totals.billed) }}
            </td>
            <td class="py-2.5 px-3 text-right tabular-nums">
              {{ formatCents(totals.paid) }}
            </td>
            <td class="py-2.5 px-3 text-right tabular-nums">
              {{ formatCents(data?.totals.outstandingCents ?? 0) }}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
    <p v-else class="text-sm text-muted py-6 text-center">
      No invoices on this matter yet.
    </p>
  </div>
</template>
