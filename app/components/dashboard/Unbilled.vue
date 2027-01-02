<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

const props = defineProps<{ data: WidgetData<'unbilled'> }>()
const count = computed(() => props.data.matters.length + props.data.more.count)
</script>

<template>
  <p v-if="!data.matters.length" class="text-sm text-muted">
    Nothing waiting to be billed.
  </p>
  <div v-else class="flex flex-col gap-3">
    <DashboardFigure :value="dollars(data.totalCents)">
      on {{ count }} {{ count === 1 ? 'matter' : 'matters' }}{{ data.oldest ? `, oldest ${shortDay(data.oldest)}` : '' }}
    </DashboardFigure>
    <ul class="divide-y divide-default">
      <DashboardRow
        v-for="m in data.matters" :key="m.matterId" :to="m.draftId ? `/billing/${m.draftId}` : `/matters/${m.matterId}`"
        :label="m.title" :value="dollars(m.cents)"
        :detail="[m.draftId ? 'Draft started' : '', m.minutes ? `${hoursOf(m.minutes)} h` : '', m.clientName].filter(Boolean).join(' · ')"
      />
      <DashboardRow v-if="data.more.count" :label="`${data.more.count} more ${data.more.count === 1 ? 'matter' : 'matters'}`" :value="dollars(data.more.cents)" quiet />
    </ul>
  </div>
</template>
