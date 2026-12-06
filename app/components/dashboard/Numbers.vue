<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

const props = defineProps<{ data: WidgetData<'numbers'> }>()
const month = computed(() => props.data.net ? new Date(`${props.data.net.month}T12:00:00`).toLocaleDateString('en-US', { month: 'long' }) : '')
</script>

<template>
  <div class="grid grid-cols-2 lg:grid-cols-4 gap-y-4">
    <NuxtLink v-if="data.cash !== undefined" to="/accounting?tab=bank" class="pe-4 group">
      <div class="text-sm text-muted">Cash in operating</div>
      <template v-if="data.cash">
        <div class="text-2xl font-bold tabular-nums group-hover:text-primary">{{ dollars(data.cash.cents) }}</div>
        <div class="text-sm" :class="data.cash.monthChangeCents >= 0 ? 'text-success' : 'text-error'">
          {{ data.cash.monthChangeCents >= 0 ? '+' : '' }}{{ dollars(data.cash.monthChangeCents) }} in the books this month
        </div>
      </template>
      <div v-else class="text-sm text-muted mt-1">No operating account yet</div>
    </NuxtLink>
    <NuxtLink v-if="data.unbilled" to="/billing" class="pe-4 lg:ps-4 lg:border-s border-default group">
      <div class="text-sm text-muted">Unbilled work</div>
      <div class="text-2xl font-bold tabular-nums group-hover:text-primary">{{ dollars(data.unbilled.cents) }}</div>
      <div class="text-sm text-muted">{{ hoursOf(data.unbilled.minutes) }} hours on {{ data.unbilled.matters }} {{ data.unbilled.matters === 1 ? 'matter' : 'matters' }}</div>
    </NuxtLink>
    <NuxtLink v-if="data.owed" to="/reports?report=receivables" class="pe-4 lg:ps-4 lg:border-s border-default group">
      <div class="text-sm text-muted">Owed to you</div>
      <div class="text-2xl font-bold tabular-nums group-hover:text-primary">{{ dollars(data.owed.cents) }}</div>
      <div class="text-sm" :class="data.owed.overdueCents ? 'text-error' : 'text-muted'">{{ data.owed.overdueCents ? `${dollars(data.owed.overdueCents)} overdue` : 'Nothing overdue' }}</div>
    </NuxtLink>
    <NuxtLink v-if="data.net" to="/reports?report=profit-and-loss" class="pe-4 lg:ps-4 lg:border-s border-default group">
      <div class="text-sm text-muted">Net income, {{ month }} so far</div>
      <div class="text-2xl font-bold tabular-nums group-hover:text-primary">{{ dollars(data.net.cents) }}</div>
      <div class="text-sm text-muted">Last month was {{ dollars(data.net.lastMonthCents) }}</div>
    </NuxtLink>
  </div>
</template>
