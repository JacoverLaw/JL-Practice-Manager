<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

defineProps<{ data: WidgetData<'invoices'> }>()
const emit = defineEmits<{ changed: [] }>()
/** The invoice whose reminder email is open. Nothing is sent until Send is pressed in it. */
const reminding = ref<string | null>(null)
const open = computed({ get: () => !!reminding.value, set: (v) => { if (!v) reminding.value = null } })
const due = (r: WidgetData<'invoices'>['rows'][number]) => r.daysLate > 0
  ? `${r.daysLate} ${r.daysLate === 1 ? 'day' : 'days'} late`
  : r.daysLate === 0 ? 'Due today' : `Due ${shortDay(r.dueOn)}`
</script>

<template>
  <div class="@container flex flex-col gap-3">
    <div class="flex items-center justify-between gap-2">
      <DashboardFigure v-if="data.overdueCount" :value="dollars(data.overdueCents)">
        overdue on {{ data.overdueCount }} {{ data.overdueCount === 1 ? 'invoice' : 'invoices' }}
      </DashboardFigure>
      <p v-else class="text-sm text-muted">
        {{ data.rows.length ? 'Nothing overdue.' : 'No invoice is overdue or due in the next two weeks.' }}
      </p>
      <UButton v-if="data.overdueCount" size="xs" color="neutral" variant="outline" label="All reminders" to="/billing?tab=reminders" />
    </div>
    <!-- Narrow cards fold the number and due date under the client, so the balance and Remind always fit. -->
    <table v-if="data.rows.length" class="w-full text-sm table-fixed">
      <thead>
        <tr class="text-left text-xs text-muted border-b border-default">
          <th class="hidden @lg:table-cell w-20 font-medium pb-2 pe-4">
            Invoice
          </th>
          <th class="font-medium pb-2 pe-4">
            Client
          </th>
          <th class="hidden @lg:table-cell w-28 font-medium pb-2 pe-4">
            Due
          </th>
          <th class="w-22 @lg:w-24 font-medium pb-2 text-right">
            Balance
          </th>
          <th class="w-18 @lg:w-20">
            <span class="sr-only">Reminder</span>
          </th>
        </tr>
      </thead>
      <tbody class="divide-y divide-default">
        <tr v-for="r in data.rows" :key="r.id" class="h-10">
          <td class="hidden @lg:table-cell pe-4">
            <NuxtLink :to="`/billing/${r.id}`" class="text-highlighted hover:text-primary hover:underline">{{ r.number ?? '—' }}</NuxtLink>
          </td>
          <td class="py-2 pe-3 @lg:pe-4">
            <div class="truncate text-highlighted" :title="r.matter ? `${r.client}: ${r.matter}` : r.client">
              {{ r.client }}
            </div>
            <div class="@lg:hidden text-xs text-muted">
              <NuxtLink :to="`/billing/${r.id}`" class="underline underline-offset-2">{{ r.number ?? 'Invoice' }}</NuxtLink>
              · <span :class="r.daysLate > 0 ? 'text-error' : ''">{{ due(r) }}</span>
            </div>
          </td>
          <td class="hidden @lg:table-cell pe-4 whitespace-nowrap" :class="r.daysLate > 0 ? 'text-error' : 'text-muted'">
            {{ due(r) }}
          </td>
          <td class="text-right tabular-nums text-highlighted">
            {{ dollars(r.owedCents) }}
          </td>
          <td class="text-right">
            <UButton v-if="r.daysLate > 0" size="xs" color="neutral" variant="outline" label="Remind" :aria-label="`Remind ${r.client} about invoice ${r.number ?? ''}`" @click="reminding = r.id" />
          </td>
        </tr>
      </tbody>
    </table>
    <p v-if="data.more" class="text-xs text-muted">
      {{ data.more }} more not shown
    </p>
    <SendEmailModal v-if="reminding" v-model:open="open" :invoice-id="reminding" kind="reminder" @sent="emit('changed')" />
  </div>
</template>
