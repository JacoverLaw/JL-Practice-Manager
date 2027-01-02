<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'
import { monthStart } from '#shared/dashboard'

const props = defineProps<{ data: WidgetData<'numbers'> }>()
const monthName = (d: string, month: 'long' | 'short' = 'long') => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month })

/** One entry per number the role may see, so the columns always fill the card. */
const items = computed(() => {
  const { cash, unbilled, owed, net } = props.data
  const out: { label: string, to: string, value: string, note: string, tone?: 'good' | 'bad', bad?: boolean }[] = []
  if (cash) {
    out.push({
      label: 'Cash in operating', to: '/accounting?tab=bank', value: dollars(cash.cents),
      note: `${cash.monthChangeCents ? `${cash.monthChangeCents > 0 ? '+' : ''}${dollars(cash.monthChangeCents)}` : 'No change'} in the books this month`,
      tone: cash.monthChangeCents > 0 ? 'good' : cash.monthChangeCents < 0 ? 'bad' : undefined
    })
  }
  else if (cash === null) out.push({ label: 'Cash in operating', to: '/accounting?tab=bank', value: '—', note: 'No operating account yet' })
  if (unbilled) out.push({ label: 'Unbilled work', to: '/billing', value: dollars(unbilled.cents), note: `${hoursOf(unbilled.minutes)} hours on ${unbilled.matters} ${unbilled.matters === 1 ? 'matter' : 'matters'}` })
  if (owed) out.push({ label: 'Owed to you', to: '/reports?report=receivables', value: dollars(owed.cents), note: owed.overdueCents ? `${dollars(owed.overdueCents)} overdue` : 'Nothing overdue', tone: owed.overdueCents ? 'bad' : undefined })
  if (net) out.push({ label: `Net income, ${monthName(net.month, 'short')} so far`, to: '/reports?report=profit-and-loss', value: dollars(net.cents), note: `${monthName(monthStart(net.month, 1))} was ${dollars(net.lastMonthCents)}`, bad: net.cents < 0 })
  return out
})
const COLS = ['', '', '', '@2xl:grid-cols-3', '@3xl:grid-cols-4'] as const
const RULE = ['', '', '', '@2xl:not-first:border-s @2xl:not-first:ps-6', '@3xl:not-first:border-s @3xl:not-first:ps-6'] as const
const TONE = { good: 'text-success', bad: 'text-error' } as const
</script>

<template>
  <div class="@container">
    <div class="grid grid-cols-2 gap-x-4 gap-y-5" :class="COLS[items.length]">
      <NuxtLink v-for="i in items" :key="i.label" :to="i.to" class="group min-w-0 border-default flex flex-col" :class="RULE[items.length]">
        <span class="text-sm text-muted">{{ i.label }}</span>
        <span class="pt-1 text-xl @sm:text-2xl font-semibold group-hover:underline decoration-1 underline-offset-4" :class="i.bad ? 'text-error' : 'text-highlighted'">{{ i.value }}</span>
        <span class="text-xs @sm:text-sm" :class="i.tone ? TONE[i.tone] : 'text-muted'">{{ i.note }}</span>
      </NuxtLink>
    </div>
  </div>
</template>
