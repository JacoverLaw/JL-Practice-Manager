<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

defineProps<{ data: WidgetData<'invoices'> }>()
const emit = defineEmits<{ changed: [] }>()
/** The invoice whose reminder email is open. Nothing is sent until Send is pressed in it. */
const reminding = ref<string | null>(null)
const open = computed({ get: () => !!reminding.value, set: (v) => { if (!v) reminding.value = null } })
</script>

<template>
  <div class="flex flex-col gap-3 flex-1">
    <p v-if="!data.rows.length" class="text-sm text-muted">
      No invoice is overdue or due in the next two weeks.
    </p>
    <div v-else class="overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="text-left text-xs text-muted">
            <th class="font-medium py-1.5 pe-2">Invoice</th>
            <th class="font-medium py-1.5 px-2">Client</th>
            <th class="font-medium py-1.5 px-2">Due</th>
            <th class="font-medium py-1.5 px-2 text-right">Balance</th>
            <th class="w-0" />
          </tr>
        </thead>
        <tbody class="divide-y divide-default">
          <tr v-for="r in data.rows" :key="r.id">
            <td class="py-1.5 pe-2"><NuxtLink :to="`/billing/${r.id}`" class="text-primary hover:underline">{{ r.number ?? '—' }}</NuxtLink></td>
            <td class="py-1.5 px-2 max-w-56 truncate" :title="r.matter">{{ r.client }}</td>
            <td class="py-1.5 px-2 whitespace-nowrap" :class="r.daysLate > 0 ? 'text-error' : ''">
              {{ r.daysLate > 0 ? `${r.daysLate} ${r.daysLate === 1 ? 'day' : 'days'} late` : r.daysLate === 0 ? 'Due today' : `Due ${shortDay(r.dueOn)}` }}
            </td>
            <td class="py-1.5 px-2 text-right tabular-nums">{{ dollars(r.owedCents) }}</td>
            <td class="py-1.5 ps-2 text-right">
              <UButton v-if="r.daysLate > 0" size="xs" color="neutral" variant="outline" label="Remind" @click="reminding = r.id" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="flex items-center justify-between gap-2 flex-wrap mt-auto">
      <span class="text-xs text-muted">
        {{ data.overdueCount ? `${data.overdueCount} overdue, ${dollars(data.overdueCents)}` : 'Nothing overdue' }}{{ data.more ? `. ${data.more} more not shown.` : '' }}
      </span>
      <UButton v-if="data.overdueCount" size="sm" color="neutral" variant="outline" label="All reminders" to="/billing?tab=reminders" />
    </div>
    <SendEmailModal v-if="reminding" v-model:open="open" :invoice-id="reminding" kind="reminder" @sent="emit('changed')" />
  </div>
</template>
