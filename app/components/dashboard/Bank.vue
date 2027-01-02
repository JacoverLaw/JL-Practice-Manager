<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

defineProps<{ data: WidgetData<'bank'> }>()
</script>

<template>
  <div class="flex flex-col gap-3">
    <DashboardFigure :value="data.waiting">
      {{ data.waiting ? `waiting, oldest ${shortDay(data.oldest)}` : 'waiting. All caught up.' }}
    </DashboardFigure>
    <ul v-if="data.waiting" class="divide-y divide-default">
      <DashboardRow v-for="a in data.accounts" :key="a.id" :label="a.name" :value="a.waiting" />
      <DashboardRow v-if="data.suggested" label="A bank rule already fits" :value="data.suggested" quiet />
    </ul>
  </div>
</template>
