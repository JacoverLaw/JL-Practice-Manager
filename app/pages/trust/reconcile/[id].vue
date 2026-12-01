<script setup lang="ts">
import { formatCents, parseDollars } from '#shared/practice'
import { TRUST_KIND_LABEL, type ReconciliationView } from '#shared/trust'

definePageMeta({ area: 'trust' })

const route = useRoute()
const toast = useToast()
const url = computed(() => `/api/trust/reconciliations/${route.params.id}`)
const { data, error } = await useFetch<ReconciliationView>(url)
if (error.value) throw createError({ statusCode: error.value.statusCode ?? 404, statusMessage: 'Reconciliation not found', fatal: true })

const rec = computed(() => data.value!.reconciliation)
const draft = computed(() => rec.value.status === 'draft')
const busy = ref(false)

const form = reactive({ statementDate: rec.value.statementDate, balance: (rec.value.statementBalanceCents / 100).toFixed(2) })
async function patch(body: Record<string, unknown>) {
  busy.value = true
  try {
    data.value = await $fetch<ReconciliationView>(url.value, { method: 'PATCH', body })
    return true
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not save that', color: 'error' })
    return false
  }
  finally {
    busy.value = false
  }
}
async function saveHeader() {
  const statementBalanceCents = parseDollars(form.balance)
  if (statementBalanceCents === null || statementBalanceCents < 0) return toast.add({ title: 'Enter the ending balance from the statement', color: 'error' })
  if (!await patch({ statementDate: form.statementDate, statementBalanceCents })) form.statementDate = rec.value.statementDate
}
const toggle = (id: string, on: boolean) => patch({ cleared: { ids: [id], on } })
const allTicked = computed(() => data.value!.entries.length > 0 && data.value!.entries.every(e => e.cleared))
const toggleAll = (on: boolean) => patch({ cleared: { ids: data.value!.entries.map(e => e.id), on } })

async function complete() {
  busy.value = true
  try {
    await $fetch(`${url.value}/complete`, { method: 'POST' })
    data.value = await $fetch<ReconciliationView>(url.value)
    toast.add({ title: 'Reconciliation completed', color: 'success' })
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not complete this', color: 'error' })
  }
  finally {
    busy.value = false
  }
}
const confirmDiscard = ref(false)
async function discard() {
  await $fetch(url.value, { method: 'DELETE' })
  await navigateTo('/trust?tab=reconcile')
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string) => day.format(new Date(`${d}T00:00:00Z`))
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <UDashboardNavbar :title="`Trust reconciliation, ${date(rec.statementDate)}`">
        <template #leading>
          <UButton icon="i-lucide-arrow-left" color="neutral" variant="ghost" to="/trust?tab=reconcile" aria-label="Back to trust" />
        </template>
        <template #trailing>
          <UBadge :color="draft ? 'warning' : 'success'" variant="subtle" :label="draft ? 'In progress' : 'Completed'" />
        </template>
        <template #right>
          <UButton color="neutral" variant="outline" icon="i-lucide-printer" label="Report" :to="`${url}/pdf`" target="_blank" external />
          <UButton v-if="draft" color="neutral" variant="ghost" icon="i-lucide-trash-2" label="Discard" @click="confirmDiscard = true" />
          <UButton v-if="draft" icon="i-lucide-check" label="Complete" :disabled="!data!.agrees" :loading="busy" @click="complete" />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="grid gap-6 lg:grid-cols-3">
        <div class="lg:col-span-2 space-y-6">
          <UCard v-if="draft">
            <form class="flex flex-wrap items-end gap-3" @submit.prevent="saveHeader">
              <UFormField label="Statement ending date">
                <UInput v-model="form.statementDate" type="date" :max="today()" />
              </UFormField>
              <UFormField label="Ending balance on the statement">
                <UInput v-model="form.balance" inputmode="decimal">
                  <template #leading>
                    <span class="text-muted">$</span>
                  </template>
                </UInput>
              </UFormField>
              <UButton type="submit" color="neutral" variant="outline" label="Update" :loading="busy" />
            </form>
          </UCard>

          <UCard :ui="{ body: 'p-0 sm:p-0' }">
            <template #header>
              <h2 class="font-semibold">
                {{ draft ? 'Tick what appears on the statement' : 'Cleared on this statement' }}
              </h2>
              <p v-if="draft" class="text-sm text-muted">
                Every trust entry up to the statement date that an earlier reconciliation has not already cleared.
              </p>
            </template>
            <table v-if="data!.entries.length" class="w-full text-sm">
              <thead class="bg-elevated/50 text-muted">
                <tr>
                  <th class="w-10 px-3 py-2">
                    <UCheckbox v-if="draft" :model-value="allTicked" aria-label="Tick all" @update:model-value="v => toggleAll(v === true)" />
                  </th>
                  <th class="px-3 py-2 text-left font-medium">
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
                </tr>
              </thead>
              <tbody class="divide-y divide-default">
                <tr v-for="e in data!.entries" :key="e.id" :class="{ 'bg-elevated/30': e.cleared && draft }">
                  <td class="px-3 py-2 align-top">
                    <UCheckbox v-if="draft" :model-value="e.cleared" :aria-label="`On the statement: ${e.memo}`" @update:model-value="v => toggle(e.id, v === true)" />
                    <UIcon v-else name="i-lucide-check" class="size-4 text-success" />
                  </td>
                  <td class="px-3 py-2 whitespace-nowrap align-top">
                    {{ date(e.date) }}
                  </td>
                  <td class="px-3 py-2 align-top">
                    <div>
                      <span class="font-medium">{{ TRUST_KIND_LABEL[e.kind] }}</span>
                      <span v-if="e.party"> · {{ e.party }}</span>
                      <span v-if="e.reference" class="text-muted"> · Ref {{ e.reference }}</span>
                    </div>
                    <div class="text-muted">
                      {{ e.clientName }} · {{ e.matterTitle }}
                    </div>
                  </td>
                  <td class="px-3 py-2 text-right tabular-nums align-top">
                    {{ e.amountCents > 0 ? formatCents(e.amountCents) : '' }}
                  </td>
                  <td class="px-3 py-2 text-right tabular-nums align-top">
                    {{ e.amountCents < 0 ? formatCents(-e.amountCents) : '' }}
                  </td>
                </tr>
              </tbody>
            </table>
            <p v-else class="px-4 py-6 text-sm text-muted">
              There are no trust entries to clear for this statement.
            </p>
          </UCard>
        </div>

        <div class="space-y-6">
          <UCard>
            <template #header>
              <h2 class="font-semibold">
                Do the three agree?
              </h2>
            </template>
            <dl class="text-sm space-y-2">
              <div class="flex justify-between gap-3">
                <dt>Statement ending balance</dt>
                <dd class="tabular-nums">
                  {{ formatCents(data!.statementCents) }}
                </dd>
              </div>
              <div class="flex justify-between gap-3 text-muted">
                <dt>Plus deposits not yet on it</dt>
                <dd class="tabular-nums">
                  {{ formatCents(data!.outstandingInCents) }}
                </dd>
              </div>
              <div class="flex justify-between gap-3 text-muted">
                <dt>Less payments not yet on it</dt>
                <dd class="tabular-nums">
                  −{{ formatCents(data!.outstandingOutCents) }}
                </dd>
              </div>
              <div class="flex justify-between gap-3 font-medium border-t border-default pt-2">
                <dt>1. Adjusted bank balance</dt>
                <dd class="tabular-nums" data-testid="adjusted-bank">
                  {{ formatCents(data!.adjustedBankCents) }}
                </dd>
              </div>
              <div class="flex justify-between gap-3 font-medium">
                <dt>2. Trust ledger balance</dt>
                <dd class="tabular-nums">
                  {{ formatCents(data!.bookCents) }}
                </dd>
              </div>
              <div class="flex justify-between gap-3 font-medium">
                <dt>3. Total of client matter balances</dt>
                <dd class="tabular-nums">
                  {{ formatCents(data!.ledgerCents) }}
                </dd>
              </div>
            </dl>
            <UAlert
              class="mt-4"
              :color="data!.agrees ? 'success' : 'warning'"
              variant="subtle"
              :icon="data!.agrees ? 'i-lucide-circle-check' : 'i-lucide-triangle-alert'"
              :title="data!.agrees ? 'All three agree.' : data!.differenceCents !== 0 ? `Off by ${formatCents(Math.abs(data!.differenceCents))}.` : 'The ledger and the books disagree.'"
              :description="data!.agrees ? undefined : data!.differenceCents !== 0 ? 'Tick the entries that are on the statement, and check the ending balance. Anything on the statement that is missing here needs to be recorded in Trust first.' : undefined"
            />
          </UCard>

          <UCard :ui="{ body: 'p-0 sm:p-0' }">
            <template #header>
              <h2 class="font-semibold">
                Client matter balances on {{ date(rec.statementDate) }}
              </h2>
            </template>
            <ul v-if="data!.matters.length" class="divide-y divide-default text-sm">
              <li v-for="m in data!.matters" :key="m.matterId" class="flex items-start gap-3 px-4 py-2.5">
                <div class="flex-1 min-w-0">
                  <div class="truncate">
                    {{ m.clientName }}
                  </div>
                  <div class="text-muted truncate">
                    {{ m.matterTitle }}
                  </div>
                </div>
                <span class="tabular-nums font-medium">{{ formatCents(m.balanceCents) }}</span>
              </li>
            </ul>
            <p v-else class="px-4 py-4 text-sm text-muted">
              No matter held money on that date.
            </p>
          </UCard>
        </div>
      </div>

      <UModal v-model:open="confirmDiscard" title="Discard this reconciliation?" description="Its ticks are thrown away. No trust entry is changed.">
        <template #footer>
          <UButton color="neutral" variant="ghost" label="Keep it" @click="confirmDiscard = false" />
          <UButton color="error" label="Discard" @click="discard" />
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
