<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

const props = defineProps<{ data: WidgetData<'pl'> }>()
const current = computed(() => props.data.months[props.data.months.length - 1]!)
const scale = computed(() => moneyScale(Math.max(0, ...props.data.months.flatMap(m => [m.incomeCents, m.expenseCents]))))
const monthName = (d: string, long = false) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: long ? 'long' : 'short' })
const pct = (c: number) => `${Math.max(c > 0 ? 1 : 0, c / scale.value.top * 100)}%`
const empty = computed(() => props.data.months.every(m => !m.incomeCents && !m.expenseCents))
const figures = computed(() => [
  { label: 'Money in', dot: 'bg-orange-500', cents: current.value.incomeCents },
  { label: 'Money out', dot: 'bg-slate-400', cents: current.value.expenseCents },
  { label: 'Net', dot: '', cents: current.value.netCents }
])
const words = (m: WidgetData<'pl'>['months'][number]) => `${monthName(m.month, true)}: in ${dollars(m.incomeCents)}, out ${dollars(m.expenseCents)}, net ${dollars(m.netCents)}`
</script>

<template>
  <div class="@container flex flex-col flex-1">
    <p v-if="empty" class="text-sm text-muted">
      Nothing in the books for the last six months yet. The books start with their opening balances.
    </p>
    <div v-else class="grid gap-x-8 gap-y-5 @xl:grid-cols-[3fr_2fr] flex-1">
      <div class="min-w-0 flex flex-col">
        <h3 class="text-xs text-muted">
          {{ monthName(current.month, true) }} so far
        </h3>
        <!-- The dots make this the chart's legend too. -->
        <dl class="mt-2 mb-4 flex flex-wrap gap-x-5 @sm:gap-x-8 gap-y-2">
          <div v-for="f in figures" :key="f.label">
            <dt class="flex items-center gap-1.5 text-sm text-muted">
              <span v-if="f.dot" class="size-2 rounded-full" :class="f.dot" />{{ f.label }}
            </dt>
            <dd class="text-lg @sm:text-xl font-semibold" :class="f.cents < 0 ? 'text-error' : 'text-highlighted'">
              {{ dollars(f.cents) }}
            </dd>
          </div>
        </dl>
        <div class="flex gap-2 flex-1">
          <div class="relative w-10 shrink-0 mb-5 text-xs text-muted tabular-nums" aria-hidden="true">
            <span v-for="t in scale.ticks" :key="t" class="absolute right-0 translate-y-1/2" :style="{ bottom: `${t / scale.top * 100}%` }">{{ dollarsShort(t) }}</span>
          </div>
          <div class="flex-1 min-w-0 flex flex-col">
            <div class="relative flex-1 min-h-36">
              <div v-for="t in scale.ticks" :key="t" class="absolute inset-x-0 border-t" :class="t ? 'border-default' : 'border-accented'" :style="{ bottom: `${t / scale.top * 100}%` }" />
              <div class="absolute inset-0 flex">
                <UTooltip v-for="m in data.months" :key="m.month" :text="words(m)" :delay-duration="0" :content="{ side: 'top' }">
                  <div class="flex-1 h-full flex items-end justify-center gap-0.5 rounded-sm hover:bg-elevated/60" tabindex="0" role="img" :aria-label="words(m)">
                    <div class="w-1/3 max-w-5 rounded-t-sm bg-orange-500" :style="{ height: pct(m.incomeCents) }" />
                    <div class="w-1/3 max-w-5 rounded-t-sm bg-slate-400" :style="{ height: pct(m.expenseCents) }" />
                  </div>
                </UTooltip>
              </div>
            </div>
            <div class="flex h-5 items-end text-xs text-muted" aria-hidden="true">
              <span v-for="m in data.months" :key="m.month" class="flex-1 text-center">{{ monthName(m.month) }}</span>
            </div>
          </div>
        </div>
      </div>
      <div class="min-w-0">
        <h3 class="text-xs text-muted mb-2">
          Biggest costs this month
        </h3>
        <p v-if="!data.costs.length" class="text-sm text-muted">
          None yet.
        </p>
        <ul v-else class="divide-y divide-default">
          <DashboardRow v-for="c in data.costs" :key="c.id" :to="c.id !== 'rest' ? `/accounting/accounts/${c.id}` : undefined" :quiet="c.id === 'rest'" :label="c.name" :value="dollars(c.cents)" />
        </ul>
      </div>
    </div>
  </div>
</template>
