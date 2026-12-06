<script setup lang="ts">
import { formatCents } from '#shared/practice'

/**
 * Unpaid invoices grouped by client, for choosing which to chase. Sends
 * either one email per client covering all of that client's ticked invoices,
 * or a separate reminder for each invoice.
 */
const emit = defineEmits<{ sent: [] }>()

interface Inv { id: string, number: string | null, matterId: string, matterTitle: string, issuedOn: string | null, dueOn: string | null, totalCents: number, balanceCents: number, sentAt: string | null, remindedAt: string | null, reminders: number }
interface Client { clientId: string, clientName: string, email: string | null, cc: string | null, balanceCents: number, invoices: Inv[] }
const { data, refresh, status } = await useFetch<{ clients: Client[], totals: { invoices: number, balanceCents: number } }>('/api/reminders')

const now = today()
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
const overdueDays = (i: Inv) => i.dueOn && i.dueOn < now ? daysBetween(i.dueOn, now) : 0
const quietDays = (i: Inv) => i.remindedAt ? daysBetween(new Date(i.remindedAt).toLocaleDateString('en-CA'), now) : null

// Which invoices are listed
const scope = ref<'all' | 'overdue' | 'quiet'>('all')
const q = ref('')
const order = ref<'client' | 'balance' | 'oldest'>('client')
const QUIET_DAYS = 14
const visible = computed<Client[]>(() => {
  const needle = q.value.trim().toLowerCase()
  const list = (data.value?.clients ?? [])
    .filter(c => !needle || c.clientName.toLowerCase().includes(needle) || c.invoices.some(i => (i.number ?? '').toLowerCase().includes(needle) || i.matterTitle.toLowerCase().includes(needle)))
    .map(c => ({
      ...c,
      invoices: c.invoices.filter(i => scope.value === 'all' || (overdueDays(i) > 0 && (scope.value === 'overdue' || (quietDays(i) ?? Infinity) >= QUIET_DAYS)))
    }))
    .filter(c => c.invoices.length)
    .map(c => ({ ...c, balanceCents: c.invoices.reduce((n, i) => n + i.balanceCents, 0) }))
  if (order.value === 'balance') list.sort((a, b) => b.balanceCents - a.balanceCents)
  if (order.value === 'oldest') list.sort((a, b) => Math.max(...b.invoices.map(overdueDays)) - Math.max(...a.invoices.map(overdueDays)))
  return list
})
const visibleIds = computed(() => visible.value.flatMap(c => c.invoices.map(i => i.id)))

// Which are ticked
const picked = ref<Set<string>>(new Set())
const setPicked = (ids: string[], on: boolean) => {
  const next = new Set(picked.value)
  for (const id of ids) on ? next.add(id) : next.delete(id)
  picked.value = next
}
const clientState = (c: Client) => {
  const n = c.invoices.filter(i => picked.value.has(i.id)).length
  return n === 0 ? false : n === c.invoices.length ? true : 'indeterminate'
}
const allState = computed(() => {
  const n = visibleIds.value.filter(id => picked.value.has(id)).length
  return n === 0 ? false : n === visibleIds.value.length ? true : 'indeterminate'
})
// Only what is still on screen counts, so a filter never sends something unseen.
const chosen = computed(() => visibleIds.value.filter(id => picked.value.has(id)))
const chosenClients = computed(() => visible.value.filter(c => c.invoices.some(i => picked.value.has(i.id))))
const chosenCents = computed(() => visible.value.reduce((n, c) => n + c.invoices.filter(i => picked.value.has(i.id)).reduce((m, i) => m + i.balanceCents, 0), 0))

const combine = ref(true)
const combinedOpen = ref(false)
const separateOpen = ref(false)
function review() {
  if (combine.value) combinedOpen.value = true
  else separateOpen.value = true
}
async function done() {
  picked.value = new Set()
  await refresh()
  emit('sent')
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string | null) => d ? day.format(new Date(`${d}T00:00:00Z`)) : ''
const short = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
</script>

<template>
  <div class="space-y-4">
    <div class="flex items-baseline gap-3">
      <span class="text-2xl font-semibold tabular-nums">{{ formatCents(data?.totals.balanceCents ?? 0) }}</span>
      <span class="text-muted">owed on {{ data?.totals.invoices ?? 0 }} unpaid {{ data?.totals.invoices === 1 ? 'invoice' : 'invoices' }} from {{ data?.clients.length ?? 0 }} {{ data?.clients.length === 1 ? 'client' : 'clients' }}</span>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <UTabs
        v-model="scope"
        :items="[{ label: 'All unpaid', value: 'all' }, { label: 'Overdue', value: 'overdue' }, { label: `Overdue, no reminder in ${QUIET_DAYS} days`, value: 'quiet' }]"
        :content="false"
        size="xs"
      />
      <UInput v-model="q" icon="i-lucide-search" placeholder="Filter by client, matter or invoice" class="w-64" aria-label="Filter" />
      <span class="flex-1" />
      <USelect
        v-model="order"
        :items="[{ label: 'Clients A to Z', value: 'client' }, { label: 'Largest balance first', value: 'balance' }, { label: 'Most overdue first', value: 'oldest' }]"
        class="w-48"
        aria-label="Order"
      />
    </div>

    <div class="flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 text-sm" :class="chosen.length ? 'border-primary/40 bg-primary/5' : 'border-default'">
      <UCheckbox :model-value="allState" :disabled="!visibleIds.length" label="Select all shown" @update:model-value="v => setPicked(visibleIds, v === true)" />
      <span class="flex-1" />
      <template v-if="chosen.length">
        <span>
          <span class="font-medium">{{ chosen.length }} {{ chosen.length === 1 ? 'invoice' : 'invoices' }}</span>
          for {{ chosenClients.length }} {{ chosenClients.length === 1 ? 'client' : 'clients' }},
          <span class="tabular-nums">{{ formatCents(chosenCents) }}</span>
        </span>
        <USwitch v-model="combine" label="One email per client" />
        <UButton
          icon="i-lucide-bell"
          :label="combine ? `Review ${chosenClients.length} ${chosenClients.length === 1 ? 'reminder' : 'reminders'}` : `Review ${chosen.length} ${chosen.length === 1 ? 'reminder' : 'reminders'}`"
          @click="review"
        />
      </template>
      <span v-else class="text-muted">Tick the invoices to remind about. A client with several gets them in one email.</span>
    </div>

    <div v-if="visible.length" class="rounded-lg border border-default divide-y divide-default overflow-hidden">
      <section v-for="c in visible" :key="c.clientId">
        <header class="flex items-center gap-3 px-4 py-2.5 bg-elevated/40">
          <UCheckbox :model-value="clientState(c)" :aria-label="`Select all invoices for ${c.clientName}`" @update:model-value="v => setPicked(c.invoices.map(i => i.id), v === true)" />
          <NuxtLink :to="`/contacts/${c.clientId}`" class="font-medium text-highlighted hover:underline truncate">{{ c.clientName }}</NuxtLink>
          <span v-if="c.email" class="text-sm text-muted truncate" :title="c.cc ? `Cc ${c.cc}` : undefined">{{ c.email }}<template v-if="c.cc"> · Cc {{ c.cc }}</template></span>
          <UBadge v-else color="warning" variant="subtle" size="sm" icon="i-lucide-mail-warning" label="No email on the client" />
          <span class="flex-1" />
          <span class="text-sm text-muted whitespace-nowrap">{{ c.invoices.length }} {{ c.invoices.length === 1 ? 'invoice' : 'invoices' }}</span>
          <span class="font-medium tabular-nums w-28 text-right">{{ formatCents(c.balanceCents) }}</span>
        </header>
        <table class="w-full text-sm table-fixed">
          <tbody class="divide-y divide-default">
            <tr v-for="i in c.invoices" :key="i.id" class="hover:bg-elevated/30 cursor-pointer" @click="setPicked([i.id], !picked.has(i.id))">
              <td class="pl-4 pr-3 py-2 w-11" @click.stop>
                <UCheckbox :model-value="picked.has(i.id)" :aria-label="`Select invoice ${i.number}`" @update:model-value="v => setPicked([i.id], v === true)" />
              </td>
              <td class="py-2 pr-4 w-24 font-mono">
                <NuxtLink :to="`/billing/${i.id}`" class="hover:underline" @click.stop>{{ i.number }}</NuxtLink>
              </td>
              <td class="py-2 pr-4 truncate">
                {{ i.matterTitle }}
              </td>
              <td class="py-2 pr-4 whitespace-nowrap text-muted w-44">
                Due {{ date(i.dueOn) }}
              </td>
              <td class="py-2 pr-4 whitespace-nowrap w-36">
                <UBadge v-if="overdueDays(i)" color="error" variant="subtle" size="sm" :label="`${overdueDays(i)} ${overdueDays(i) === 1 ? 'day' : 'days'} overdue`" />
                <span v-else class="text-muted">Not due yet</span>
              </td>
              <td class="py-2 pr-4 whitespace-nowrap text-muted w-56">
                <template v-if="i.remindedAt">
                  {{ i.reminders > 1 ? `${i.reminders} reminders, last` : 'Reminded' }} {{ short.format(new Date(i.remindedAt)) }}
                </template>
                <template v-else-if="i.sentAt">
                  Emailed {{ short.format(new Date(i.sentAt)) }}, no reminder yet
                </template>
                <template v-else>
                  Never emailed
                </template>
              </td>
              <td class="py-2 pr-4 text-right tabular-nums w-28">
                {{ formatCents(i.balanceCents) }}
                <div v-if="i.balanceCents !== i.totalCents" class="text-xs text-muted">
                  of {{ formatCents(i.totalCents) }}
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </section>
    </div>
    <div v-else-if="status !== 'pending'" class="flex flex-col items-center text-center gap-2 py-20">
      <UIcon name="i-lucide-circle-check" class="size-9 text-success" />
      <p class="font-medium">
        {{ data?.totals.invoices ? 'No unpaid invoices match.' : 'No unpaid invoices.' }}
      </p>
    </div>

    <CombinedReminderModal v-model:open="combinedOpen" :invoice-ids="chosen" @done="done" />
    <BulkEmailModal v-model:open="separateOpen" :invoice-ids="chosen" kind="reminder" @done="done" />
  </div>
</template>
