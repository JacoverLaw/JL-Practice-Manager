<script setup lang="ts">
import { formatCents } from '#shared/practice'

/**
 * Who owes the firm (receivables) or whom the firm owes (payables) on a day,
 * by how late it is, grouped by client or vendor. Click a name to see the
 * invoices or bills behind it.
 */
const props = defineProps<{
  kind: 'receivables' | 'payables'
  report: {
    asOf: string
    owedCents: number
    count: number
    buckets: Record<string, number>
    groups: { id: string, name: string, owedCents: number, buckets: Record<string, number>, items: { id: string, number: string | null, date: string, dueOn: string, daysLate: number, bucket: string, owedCents: number, matter?: string, markedPaidOn?: string | null }[] }[]
  }
}>()

const BUCKETS = [
  { key: 'current', label: 'Not yet due' },
  { key: 'd1to30', label: '1-30' },
  { key: 'd31to60', label: '31-60' },
  { key: 'd61to90', label: '61-90' },
  { key: 'over90', label: '90+' }
]
const receivables = computed(() => props.kind === 'receivables')
const open = reactive<Record<string, boolean>>({})

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string) => day.format(new Date(`${d}T00:00:00Z`))
const cell = (cents: number) => cents ? formatCents(cents) : ''
const itemLink = (id: string) => receivables.value ? `/billing/${id}` : { path: '/accounting', query: { tab: 'bills' } }
</script>

<template>
  <UCard :ui="{ body: 'p-0 sm:p-0' }">
    <template #header>
      <div class="flex items-center gap-3">
        <div class="flex-1">
          <h2 class="font-semibold">
            {{ receivables ? 'Accounts receivable' : 'Accounts payable' }}
          </h2>
          <p class="text-sm text-muted">
            As of {{ date(report.asOf) }} · {{ receivables ? 'issued invoices not yet paid' : 'bills not yet paid' }}, by days past due
          </p>
        </div>
        <div class="text-right">
          <p class="text-sm text-muted">
            {{ receivables ? 'Clients owe' : 'The firm owes' }}
          </p>
          <p class="text-2xl font-semibold text-highlighted" :data-testid="`${kind}-total`">
            {{ formatCents(report.owedCents) }}
          </p>
        </div>
      </div>
    </template>
    <div v-if="report.groups.length" class="overflow-x-auto">
      <table class="w-full min-w-[40rem] text-sm" :data-testid="`report-${kind}`">
        <thead class="bg-elevated/50 text-muted">
          <tr>
            <th class="min-w-52 px-4 py-2 text-left font-medium">
              {{ receivables ? 'Client' : 'Vendor' }}
            </th>
            <th v-for="b in BUCKETS" :key="b.key" class="px-3 py-2 text-right font-medium whitespace-nowrap">
              {{ b.label }}
            </th>
            <th class="px-4 py-2 text-right font-medium">
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          <template v-for="g in report.groups" :key="g.id">
            <tr class="border-t border-default hover:bg-elevated/30 cursor-pointer" @click="open[g.id] = !open[g.id]">
              <td class="px-4 py-2">
                <button type="button" class="text-left" :aria-expanded="!!open[g.id]" @click.stop="open[g.id] = !open[g.id]">
                  <UIcon :name="open[g.id] ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3.5 text-muted align-[-2px] mr-1" />
                  {{ g.name }} <span class="text-muted">· {{ g.items.length }}</span>
                </button>
              </td>
              <td v-for="b in BUCKETS" :key="b.key" class="px-3 py-2 text-right tabular-nums" :class="b.key === 'over90' && g.buckets[b.key] ? 'text-error' : ''">
                {{ cell(g.buckets[b.key] ?? 0) }}
              </td>
              <td class="px-4 py-2 text-right tabular-nums font-medium">
                {{ formatCents(g.owedCents) }}
              </td>
            </tr>
            <template v-if="open[g.id]">
              <tr v-for="r in g.items" :key="r.id" class="bg-elevated/20 text-muted">
                <td class="pl-10 pr-4 py-1.5">
                  <NuxtLink :to="itemLink(r.id)" class="hover:underline text-default">
                    {{ receivables ? `Invoice ${r.number ?? ''}` : (r.number ? `Bill ${r.number}` : 'Bill') }}
                  </NuxtLink>
                  · {{ date(r.date) }}<template v-if="r.daysLate > 0">
                    · {{ r.daysLate }} day{{ r.daysLate === 1 ? '' : 's' }} late
                  </template><template v-else>
                    · due {{ date(r.dueOn) }}
                  </template>
                  <span v-if="r.matter" class="block text-xs">{{ r.matter }}</span>
                  <span v-if="r.markedPaidOn" class="block text-xs">Marked paid {{ date(r.markedPaidOn) }}, waiting for its bank or card line</span>
                </td>
                <td v-for="b in BUCKETS" :key="b.key" class="px-3 py-1.5 text-right tabular-nums">
                  {{ r.bucket === b.key ? formatCents(r.owedCents) : '' }}
                </td>
                <td />
              </tr>
            </template>
          </template>
          <tr class="border-t border-accented font-semibold">
            <td class="px-4 py-3">
              Total
            </td>
            <td v-for="b in BUCKETS" :key="b.key" class="px-3 py-3 text-right tabular-nums">
              {{ cell(report.buckets[b.key] ?? 0) }}
            </td>
            <td class="px-4 py-3 text-right tabular-nums">
              {{ formatCents(report.owedCents) }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else class="px-4 py-6 text-sm text-muted">
      {{ receivables ? 'No client owes anything on this day.' : 'No bill was waiting to be paid on this day.' }}
    </p>
    <template #footer>
      <p class="text-sm text-muted">
        <template v-if="receivables">
          The books are kept on cash basis, so this is not an account in the ledger: fees count as income when the money arrives. Payments and write-offs after this day are added back. Drafts and voided invoices are left out.
        </template>
        <template v-else>
          The books are kept on cash basis, so this is not an account in the ledger: a bill counts as an expense when it is paid. Payments after this day are added back. Voided bills are left out.
        </template>
      </p>
    </template>
  </UCard>
</template>
