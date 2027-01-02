<script setup lang="ts">
import { formatCents } from '#shared/practice'
import { formatHours } from '#shared/time'
import type { MatterMoney } from '~~/server/utils/matterOverview'

/** The six money cards at the top of a matter: what to bill, what is owed, what is held, and the totals behind them. */
const props = defineProps<{ money: MatterMoney, billingMode: 'hourly' | 'flat_fee' | 'mixed', starting?: boolean }>()
defineEmits<{ invoice: [], open: [tab: string] }>()

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const date = (d: string | null) => d ? day.format(new Date(`${d}T00:00:00Z`)) : ''

const m = computed(() => props.money)
const billablePct = computed(() => m.value.time.minutes ? Math.round(m.value.time.billableMinutes / m.value.time.minutes * 100) : 0)
const collectedPct = computed(() => m.value.billed.cents ? Math.min(100, Math.round(m.value.billed.collectedCents / m.value.billed.cents * 100)) : 0)
/** Trust money that could go toward what is owed right now. */
const trustCanCover = computed(() => Math.min(m.value.trustCents, m.value.outstanding.cents))
/** Each part is only worth a line of its own when there is more than one. */
const unbilledParts = computed(() => [m.value.unbilled.minutes, m.value.unbilled.expenseCents, m.value.unbilled.flatFeeCents].filter(Boolean).length)
const card = 'rounded-lg border border-default bg-default p-4 flex flex-col gap-1'
const label = 'flex items-center justify-between gap-2 text-sm text-muted min-h-6'
const figure = 'text-2xl font-semibold text-highlighted'
const lesser = 'text-lg font-semibold text-highlighted'
</script>

<template>
  <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
    <div :class="card" data-card="unbilled">
      <div :class="label">
        <span>Ready to bill</span>
        <UButton v-if="m.drafts.latestId" size="xs" color="neutral" variant="outline" label="Open draft" :to="`/billing/${m.drafts.latestId}`" />
        <UButton v-else-if="m.unbilled.totalCents" size="xs" color="neutral" variant="outline" label="Start invoice" :loading="starting" @click="$emit('invoice')" />
      </div>
      <div :class="figure">
        {{ formatCents(m.unbilled.totalCents) }}
      </div>
      <div class="text-sm text-muted space-y-0.5">
        <div v-if="m.unbilled.minutes" class="flex justify-between gap-2">
          <span>Time, {{ formatHours(m.unbilled.minutes) }}h</span><span v-if="unbilledParts > 1" class="tabular-nums">{{ formatCents(m.unbilled.timeCents) }}</span>
        </div>
        <div v-if="m.unbilled.expenseCents" class="flex justify-between gap-2">
          <span>Expenses</span><span v-if="unbilledParts > 1" class="tabular-nums">{{ formatCents(m.unbilled.expenseCents) }}</span>
        </div>
        <div v-if="m.unbilled.flatFeeCents" class="flex justify-between gap-2">
          <span>Flat fee</span><span v-if="unbilledParts > 1" class="tabular-nums">{{ formatCents(m.unbilled.flatFeeCents) }}</span>
        </div>
        <div v-if="m.unbilled.oldest">
          Oldest from {{ date(m.unbilled.oldest) }}
        </div>
        <div v-if="m.drafts.count">
          {{ m.drafts.count === 1 ? 'A draft invoice' : `${m.drafts.count} draft invoices` }} for {{ formatCents(m.drafts.totalCents) }}
        </div>
        <div v-if="!m.unbilled.totalCents && !m.drafts.count">
          Nothing is waiting to be billed.
        </div>
      </div>
    </div>

    <button type="button" :class="[card, 'text-left hover:bg-elevated/50']" data-card="outstanding" @click="$emit('open', 'invoices')">
      <span :class="label">Outstanding balance<UIcon name="i-lucide-chevron-right" class="size-4 text-dimmed" aria-hidden="true" /></span>
      <div :class="figure">
        {{ formatCents(m.outstanding.cents) }}
      </div>
      <div class="text-sm text-muted space-y-0.5">
        <div v-if="m.outstanding.count">
          {{ m.outstanding.count === 1 ? '1 unpaid invoice' : `${m.outstanding.count} unpaid invoices` }}
        </div>
        <div v-if="m.outstanding.overdueCents" class="text-error ">
          {{ formatCents(m.outstanding.overdueCents) }} overdue, oldest due {{ date(m.outstanding.oldestDue) }}
        </div>
        <div v-else-if="m.outstanding.oldestDue">
          Next due {{ date(m.outstanding.oldestDue) }}
        </div>
        <div v-if="!m.outstanding.count">
          Nothing is owed.
        </div>
      </div>
    </button>

    <button type="button" :class="[card, 'text-left hover:bg-elevated/50']" data-card="trust" @click="$emit('open', 'trust')">
      <span :class="label">Trust funds held<UIcon name="i-lucide-chevron-right" class="size-4 text-dimmed" aria-hidden="true" /></span>
      <div :class="figure">
        {{ formatCents(m.trustCents) }}
      </div>
      <div class="text-sm text-muted">
        <span v-if="trustCanCover > 0">Could pay {{ formatCents(trustCanCover) }} of the balance owed.</span>
        <span v-else-if="m.trustCents > 0">Held for this matter in the IOLTA account.</span>
        <span v-else>No money is held in trust for this matter.</span>
      </div>
    </button>

    <button type="button" :class="[card, 'text-left hover:bg-elevated/50']" data-card="time" @click="$emit('open', 'time')">
      <span :class="label">Time recorded<UIcon name="i-lucide-chevron-right" class="size-4 text-dimmed" aria-hidden="true" /></span>
      <div class="flex items-baseline gap-2">
        <span :class="lesser">{{ formatCents(m.time.billableCents) }}</span>
        <span class="text-muted tabular-nums">{{ formatHours(m.time.minutes) }}h</span>
      </div>
      <UProgress v-if="m.time.nonBillableMinutes" :model-value="billablePct" size="xs" color="neutral" class="my-1" />
      <div class="text-sm text-muted space-y-0.5">
        <div v-if="!m.time.minutes">
          No time recorded.
        </div>
        <div v-else-if="!m.time.nonBillableMinutes">
          All of it billable
        </div>
        <div v-else class="flex justify-between gap-2">
          <span>Billable, {{ formatHours(m.time.billableMinutes) }}h</span><span class="tabular-nums">{{ formatCents(m.time.billableCents) }}</span>
        </div>
        <div v-if="m.time.nonBillableMinutes" class="flex justify-between gap-2">
          <span>Not billable, {{ formatHours(m.time.nonBillableMinutes) }}h</span><span class="tabular-nums">{{ formatCents(m.time.nonBillableCents) }}</span>
        </div>
        <div v-if="billingMode === 'flat_fee' && m.time.minutes">
          Flat fee matter: hours are tracked, not billed.
        </div>
      </div>
    </button>

    <button type="button" :class="[card, 'text-left hover:bg-elevated/50']" data-card="expenses" @click="$emit('open', 'time')">
      <span :class="label">Expenses<UIcon name="i-lucide-chevron-right" class="size-4 text-dimmed" aria-hidden="true" /></span>
      <div :class="lesser">
        {{ formatCents(m.expenses.totalCents) }}
      </div>
      <div class="text-sm text-muted space-y-0.5">
        <div v-if="m.expenses.count">
          {{ m.expenses.count === 1 ? '1 expense' : `${m.expenses.count} expenses` }}
        </div>
        <div v-if="m.expenses.totalCents !== m.expenses.billableCents" class="flex justify-between gap-2">
          <span>Not passed on to the client</span><span class="tabular-nums">{{ formatCents(m.expenses.totalCents - m.expenses.billableCents) }}</span>
        </div>
        <div v-if="!m.expenses.count">
          No costs recorded.
        </div>
      </div>
    </button>

    <button type="button" :class="[card, 'text-left hover:bg-elevated/50']" data-card="billed" @click="$emit('open', 'invoices')">
      <span :class="label">Billed and collected<UIcon name="i-lucide-chevron-right" class="size-4 text-dimmed" aria-hidden="true" /></span>
      <div class="flex items-baseline gap-2">
        <span :class="lesser">{{ formatCents(m.billed.collectedCents) }}</span>
        <span class="text-muted tabular-nums">of {{ formatCents(m.billed.cents) }} billed</span>
      </div>
      <UProgress v-if="m.billed.cents" :model-value="collectedPct" size="xs" color="success" class="my-1" />
      <div class="text-sm text-muted space-y-0.5">
        <div v-if="m.billed.count">
          {{ m.billed.count === 1 ? '1 invoice' : `${m.billed.count} invoices` }}, {{ collectedPct }}% collected
        </div>
        <div v-if="m.billed.lastPaid">
          Last payment {{ date(m.billed.lastPaid) }}
        </div>
        <div v-if="!m.billed.count">
          No invoices issued yet.
        </div>
      </div>
    </button>
  </div>
</template>
