<script setup lang="ts">
import { formatCents } from '#shared/practice'
import { TRUST_KIND_LABEL } from '#shared/trust'

/** One matter's trust ledger: the balance, every entry with the balance after it, and the two ways to add one. */
const props = defineProps<{ matterId: string }>()
const emit = defineEmits<{ changed: [] }>()
const toast = useToast()

const { data, refresh } = await useFetch('/api/trust/transactions', { query: computed(() => ({ matterId: props.matterId })) })
type Row = NonNullable<typeof data.value>['rows'][number]

const adding = ref(false)
const kind = ref<'deposit' | 'disbursement'>('deposit')
function add(k: 'deposit' | 'disbursement') {
  kind.value = k
  adding.value = true
}
async function changed() {
  await refresh()
  emit('changed')
}

const reversing = ref<Row | null>(null)
const reason = ref('')
const busy = ref(false)
function startReverse(row: Row) {
  reason.value = ''
  reversing.value = row
}
async function reverse() {
  if (!reversing.value || !reason.value.trim()) return
  busy.value = true
  try {
    await $fetch(`/api/trust/transactions/${reversing.value.id}/reverse`, { method: 'POST', body: { reason: reason.value } })
    reversing.value = null
    toast.add({ title: 'Entry reversed', color: 'success' })
    await changed()
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not reverse this', color: 'error' })
  }
  finally {
    busy.value = false
  }
}
const canReverse = (r: Row) => (r.kind === 'deposit' || r.kind === 'disbursement') && !r.reversedById

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string) => day.format(new Date(`${d}T00:00:00Z`))
defineExpose({ refresh })
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center gap-3">
      <div>
        <div class="text-sm text-muted">
          Held in trust
        </div>
        <div class="text-2xl font-semibold text-highlighted" data-testid="trust-balance">
          {{ formatCents(data?.balanceCents ?? 0) }}
        </div>
      </div>
      <div class="ml-auto flex gap-2">
        <UButton v-if="data?.rows.length" size="sm" color="neutral" variant="ghost" icon="i-lucide-printer" label="Ledger" :to="`/api/trust/ledger/${matterId}/pdf`" target="_blank" external />
        <UButton size="sm" color="neutral" variant="outline" icon="i-lucide-arrow-down-to-line" label="Deposit" @click="add('deposit')" />
        <UButton size="sm" color="neutral" variant="outline" icon="i-lucide-arrow-up-from-line" label="Pay out" :disabled="!(data?.balanceCents)" @click="add('disbursement')" />
      </div>
    </div>

    <div v-if="data?.rows.length" class="overflow-x-auto rounded-lg border border-default">
      <table class="w-full text-sm">
        <thead class="bg-elevated/50 text-muted">
          <tr>
            <th class="px-3 py-2 text-left font-medium whitespace-nowrap">
              Date
            </th>
            <th class="px-3 py-2 text-left font-medium">
              Entry
            </th>
            <th class="px-3 py-2 text-right font-medium">
              In
            </th>
            <th class="px-3 py-2 text-right font-medium">
              Out
            </th>
            <th class="px-3 py-2 text-right font-medium">
              Balance
            </th>
            <th class="w-8" />
          </tr>
        </thead>
        <tbody class="divide-y divide-default">
          <tr v-for="r in data.rows" :key="r.id" :class="{ 'text-muted': r.reversedById || r.kind === 'reversal' }">
            <td class="px-3 py-2 whitespace-nowrap align-top">
              {{ date(r.date) }}
            </td>
            <td class="px-3 py-2 align-top">
              <div class="flex flex-wrap items-center gap-x-2">
                <span class="font-medium" :class="{ 'line-through': r.reversedById }">{{ TRUST_KIND_LABEL[r.kind] }}</span>
                <span v-if="r.party">{{ r.kind === 'deposit' ? 'from' : r.kind === 'reversal' ? '·' : 'to' }} {{ r.party }}</span>
                <UBadge v-if="r.reversedById" color="neutral" variant="subtle" size="sm" label="Reversed" />
                <NuxtLink v-if="r.invoiceId" :to="`/billing/${r.invoiceId}`" class="text-primary hover:underline">Invoice {{ r.invoiceNumber }}</NuxtLink>
              </div>
              <div class="text-muted">
                {{ r.memo }}<span v-if="r.reference"> · Ref {{ r.reference }}</span>
              </div>
            </td>
            <td class="px-3 py-2 text-right tabular-nums align-top">
              {{ r.amountCents > 0 ? formatCents(r.amountCents) : '' }}
            </td>
            <td class="px-3 py-2 text-right tabular-nums align-top">
              {{ r.amountCents < 0 ? formatCents(-r.amountCents) : '' }}
            </td>
            <td class="px-3 py-2 text-right tabular-nums font-medium align-top">
              {{ formatCents(r.balanceCents) }}
            </td>
            <td class="px-1 py-1 align-top">
              <UTooltip v-if="canReverse(r)" text="Reverse this entry">
                <UButton icon="i-lucide-undo-2" color="neutral" variant="ghost" size="xs" aria-label="Reverse this entry" @click="startReverse(r)" />
              </UTooltip>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else class="text-sm text-muted">
      No money has been held in trust for this matter.
    </p>

    <TrustEntryModal v-model:open="adding" :kind="kind" :matter-id="matterId" @saved="changed" />

    <UModal :open="!!reversing" title="Reverse this entry" description="The entry stays on the ledger and a matching reversal is added today. Nothing is deleted." @update:open="v => { if (!v) reversing = null }">
      <template #body>
        <form class="space-y-4" @submit.prevent="reverse">
          <p v-if="reversing" class="text-sm">
            {{ TRUST_KIND_LABEL[reversing.kind] }} of <span class="font-medium">{{ formatCents(Math.abs(reversing.amountCents)) }}</span> on {{ date(reversing.date) }}.
          </p>
          <UFormField label="Why is it being reversed?">
            <UInput v-model="reason" placeholder="Entered on the wrong matter" class="w-full" />
          </UFormField>
          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" label="Cancel" @click="reversing = null" />
            <UButton type="submit" color="error" label="Reverse entry" :loading="busy" :disabled="!reason.trim()" />
          </div>
        </form>
      </template>
    </UModal>
  </div>
</template>
