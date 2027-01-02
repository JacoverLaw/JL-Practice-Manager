<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

defineProps<{ data: WidgetData<'bills'> }>()
</script>

<template>
  <div class="flex flex-col gap-3">
    <DashboardFigure :value="dollars(data.totalCents)">
      {{ data.count }} {{ data.count === 1 ? 'bill' : 'bills' }} unpaid
    </DashboardFigure>
    <ul v-if="data.rows.length" class="divide-y divide-default">
      <DashboardRow
        v-for="b in data.rows" :key="b.id" :label="b.vendor" :value="dollars(b.balanceCents)"
        :detail="b.markedPaidOn ? 'Marked paid' : `${b.late ? 'Was due' : 'Due'} ${shortDay(b.dueOn)}`"
        :detail-late="b.late && !b.markedPaidOn"
      />
    </ul>
    <p v-else class="text-sm text-muted">
      Nothing to pay.
    </p>
  </div>
</template>
