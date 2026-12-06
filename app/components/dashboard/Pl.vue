<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

const props = defineProps<{ data: WidgetData<'pl'> }>()
const current = computed(() => props.data.months[props.data.months.length - 1]!)
const max = computed(() => Math.max(1, ...props.data.months.flatMap(m => [m.incomeCents, m.expenseCents])))
const monthName = (d: string, long = false) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: long ? 'long' : 'short' })
const pct = (c: number) => `${Math.max(c > 0 ? 1 : 0, c / max.value * 100)}%`
const empty = computed(() => props.data.months.every(m => !m.incomeCents && !m.expenseCents))
</script>

<template>
  <div class="flex flex-col gap-4">
    <div class="flex gap-6 flex-wrap">
      <div><div class="text-xs text-muted">Money in, {{ monthName(current.month) }}</div><div class="text-xl font-bold tabular-nums">{{ dollars(current.incomeCents) }}</div></div>
      <div><div class="text-xs text-muted">Money out, {{ monthName(current.month) }}</div><div class="text-xl font-bold tabular-nums">{{ dollars(current.expenseCents) }}</div></div>
      <div><div class="text-xs text-muted">Net, {{ monthName(current.month) }}</div><div class="text-xl font-bold tabular-nums" :class="current.netCents < 0 ? 'text-error' : 'text-success'">{{ dollars(current.netCents) }}</div></div>
    </div>
    <p v-if="empty" class="text-sm text-muted">
      Nothing in the books for the last six months yet. The books start with their opening balances.
    </p>
    <div v-else class="flex gap-6 flex-wrap">
      <div class="flex-[3_1_320px] min-w-0">
        <div class="flex items-end gap-3 h-36 border-b border-default px-1" role="img" :aria-label="data.months.map(m => `${monthName(m.month)}: in ${dollars(m.incomeCents)}, out ${dollars(m.expenseCents)}`).join('; ')">
          <div v-for="m in data.months" :key="m.month" class="flex-1 h-full flex items-end justify-center gap-0.5" :title="`${monthName(m.month, true)}: in ${dollars(m.incomeCents)}, out ${dollars(m.expenseCents)}, net ${dollars(m.netCents)}`">
            <div class="w-2/5 rounded-t-sm bg-orange-500" :style="{ height: pct(m.incomeCents) }" />
            <div class="w-2/5 rounded-t-sm bg-slate-400" :style="{ height: pct(m.expenseCents) }" />
          </div>
        </div>
        <div class="flex gap-3 px-1 pt-1">
          <div v-for="m in data.months" :key="m.month" class="flex-1 text-center text-xs text-muted">{{ monthName(m.month) }}</div>
        </div>
        <div class="flex gap-4 mt-2 text-xs text-muted">
          <span class="flex items-center gap-1.5"><span class="size-2.5 rounded-sm bg-orange-500" />Money in</span>
          <span class="flex items-center gap-1.5"><span class="size-2.5 rounded-sm bg-slate-400" />Money out</span>
          <span>{{ monthName(current.month) }} is month to date</span>
        </div>
      </div>
      <div class="flex-[2_1_200px] min-w-0">
        <div class="text-xs text-muted mb-1">Biggest costs this month</div>
        <p v-if="!data.costs.length" class="text-sm text-muted">None yet.</p>
        <ul class="divide-y divide-default text-sm">
          <li v-for="c in data.costs" :key="c.id" class="flex justify-between gap-3 py-1.5">
            <NuxtLink v-if="c.id !== 'rest'" :to="`/accounting/accounts/${c.id}`" class="truncate hover:text-primary">{{ c.name }}</NuxtLink>
            <span v-else class="text-muted">{{ c.name }}</span>
            <span class="tabular-nums">{{ dollars(c.cents) }}</span>
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>
