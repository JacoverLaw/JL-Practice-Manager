<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

defineProps<{ data: WidgetData<'unbilled'> }>()
</script>

<template>
  <div class="flex flex-col gap-3 flex-1">
    <p v-if="!data.matters.length" class="text-sm text-muted">
      Nothing waiting to be billed.
    </p>
    <ul v-else class="divide-y divide-default text-sm">
      <li v-for="m in data.matters" :key="m.matterId" class="flex items-center justify-between gap-3 py-1.5">
        <NuxtLink :to="m.draftId ? `/billing/${m.draftId}` : `/matters/${m.matterId}`" class="min-w-0 hover:text-primary">
          <div class="truncate">{{ m.title }}</div>
          <div class="text-xs text-muted truncate">{{ m.clientName }}{{ m.minutes ? ` · ${hoursOf(m.minutes)} h` : '' }}{{ m.draftId ? ' · draft started' : '' }}</div>
        </NuxtLink>
        <span class="tabular-nums">{{ dollars(m.cents) }}</span>
      </li>
      <li v-if="data.more.count" class="flex justify-between py-1.5 text-muted">
        <span>{{ data.more.count }} more {{ data.more.count === 1 ? 'matter' : 'matters' }}</span><span class="tabular-nums">{{ dollars(data.more.cents) }}</span>
      </li>
    </ul>
    <div class="flex items-center justify-between gap-2 mt-auto">
      <span class="text-xs text-muted">{{ data.oldest ? `Oldest unbilled work ${shortDay(data.oldest)}` : '' }}</span>
      <UButton v-if="data.matters.length" size="sm" label="Make invoices" to="/billing" />
    </div>
  </div>
</template>
