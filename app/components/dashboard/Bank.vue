<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

defineProps<{ data: WidgetData<'bank'> }>()
</script>

<template>
  <div class="flex flex-col gap-3 flex-1">
    <div class="flex items-baseline gap-2">
      <span class="text-2xl font-bold tabular-nums">{{ data.waiting }}</span>
      <span class="text-sm text-muted">{{ data.waiting ? `waiting, oldest ${shortDay(data.oldest)}` : 'waiting. All caught up.' }}</span>
    </div>
    <ul v-if="data.waiting" class="divide-y divide-default text-sm">
      <li v-for="a in data.accounts" :key="a.id" class="flex justify-between py-1.5">
        <span>{{ a.name }}</span><span class="tabular-nums">{{ a.waiting }}</span>
      </li>
      <li v-if="data.suggested" class="flex justify-between py-1.5 text-muted">
        <span>A bank rule already fits</span><span class="tabular-nums">{{ data.suggested }}</span>
      </li>
    </ul>
    <UButton v-if="data.waiting" size="sm" label="Review" to="/accounting?tab=bank" class="self-start mt-auto" />
  </div>
</template>
