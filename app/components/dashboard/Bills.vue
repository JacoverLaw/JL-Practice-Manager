<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

defineProps<{ data: WidgetData<'bills'> }>()
</script>

<template>
  <div class="flex flex-col gap-3">
    <div class="flex items-baseline gap-2">
      <span class="text-2xl font-bold tabular-nums">{{ dollars(data.totalCents) }}</span>
      <span class="text-sm text-muted">{{ data.count }} {{ data.count === 1 ? 'bill' : 'bills' }} unpaid</span>
    </div>
    <ul v-if="data.rows.length" class="divide-y divide-default text-sm">
      <li v-for="b in data.rows" :key="b.id" class="flex justify-between gap-3 py-1.5">
        <span class="min-w-0 truncate">
          {{ b.vendor }}
          <span :class="b.late ? 'text-error' : 'text-muted'">{{ b.markedPaidOn ? 'marked paid' : `${b.late ? 'was due' : 'due'} ${shortDay(b.dueOn)}` }}</span>
        </span>
        <span class="tabular-nums">{{ dollars(b.balanceCents) }}</span>
      </li>
    </ul>
    <p v-else class="text-sm text-muted">Nothing to pay.</p>
  </div>
</template>
