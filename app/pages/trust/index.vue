<script setup lang="ts">
import type { DataColumn } from '~/utils/table'
import { formatCents, parseDollars } from '#shared/practice'
import { TRUST_KIND_LABEL } from '#shared/trust'

definePageMeta({ area: 'trust' })

const route = useRoute()
const toast = useToast()
const tab = ref<'balances' | 'entries' | 'reconcile'>(route.query.tab === 'reconcile' ? 'reconcile' : 'balances')
const showEmpty = ref(false)
const { data, refresh: refreshSummary } = await useFetch('/api/trust')
const { data: entries, refresh: refreshEntries } = await useFetch('/api/trust/transactions', { query: { limit: 2000 } })
const refresh = () => Promise.all([refreshSummary(), refreshEntries()])

type Balance = NonNullable<typeof data.value>['balances'][number]
type Entry = NonNullable<typeof entries.value>['rows'][number]

const balances = computed(() => (data.value?.balances ?? []).filter(b => showEmpty.value || b.balanceCents !== 0))
const withMoney = computed(() => (data.value?.balances ?? []).filter(b => b.balanceCents > 0).length)
/** The trust bank account in the books must equal what the matters hold between them. */
const agrees = computed(() => !!data.value && data.value.bankCents === data.value.heldCents && data.value.owedCents === data.value.heldCents)

const adding = ref(false)
const kind = ref<'deposit' | 'disbursement'>('deposit')
function add(k: 'deposit' | 'disbursement') {
  kind.value = k
  adding.value = true
}

// Reconciliations
const { data: recs } = await useFetch('/api/trust/reconciliations')
const openRec = computed(() => recs.value?.rows.find(r => r.status === 'draft'))
const lastRec = computed(() => recs.value?.rows.find(r => r.status === 'completed'))
const recForm = reactive({ statementDate: '', balance: '' })
const starting = ref(false)
async function startRec() {
  const statementBalanceCents = parseDollars(recForm.balance)
  if (!recForm.statementDate) return toast.add({ title: 'Enter the statement ending date', color: 'error' })
  if (statementBalanceCents === null || statementBalanceCents < 0) return toast.add({ title: 'Enter the ending balance from the statement', color: 'error' })
  starting.value = true
  try {
    const rec = await $fetch('/api/trust/reconciliations', { method: 'POST', body: { statementDate: recForm.statementDate, statementBalanceCents } })
    await navigateTo(`/trust/reconcile/${rec.id}`)
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not start the reconciliation', color: 'error' })
  }
  finally {
    starting.value = false
  }
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string) => day.format(new Date(`${d}T00:00:00Z`))
const right = { class: { th: 'text-right', td: 'text-right tabular-nums' } }
const balanceColumns: DataColumn<Balance>[] = [
  { accessorKey: 'clientName', header: 'Client' },
  { accessorKey: 'matterTitle', header: 'Matter' },
  { id: 'matterNumber', accessorFn: r => Number(r.matterNumber) || 0, header: 'No.', hidden: true },
  { accessorKey: 'lastActivity', header: 'Last activity', cell: ({ row }) => date(row.original.lastActivity) },
  { accessorKey: 'entries', header: 'Entries', meta: right, hidden: true },
  { accessorKey: 'balanceCents', header: 'Held in trust', meta: right, cell: ({ row }) => formatCents(row.original.balanceCents) }
]
const entryColumns: DataColumn<Entry>[] = [
  { accessorKey: 'date', header: 'Date', cell: ({ row }) => date(row.original.date) },
  { accessorKey: 'clientName', header: 'Client' },
  { accessorKey: 'matterTitle', header: 'Matter' },
  { accessorKey: 'kind', header: 'Entry' },
  { accessorKey: 'party', header: 'From or to' },
  { accessorKey: 'memo', header: 'For', hidden: true },
  { accessorKey: 'reference', header: 'Reference', hidden: true },
  { accessorKey: 'amountCents', header: 'Amount', meta: right },
  { accessorKey: 'balanceCents', header: 'Matter balance after', meta: right, cell: ({ row }) => formatCents(row.original.balanceCents) }
]
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <UDashboardNavbar title="Trust">
        <template #right>
          <UButton color="neutral" variant="outline" icon="i-lucide-arrow-up-from-line" label="Pay out" :disabled="!withMoney" @click="add('disbursement')" />
          <UButton icon="i-lucide-arrow-down-to-line" label="Record deposit" @click="add('deposit')" />
        </template>
      </UDashboardNavbar>
      <UDashboardToolbar>
        <UTabs v-model="tab" :items="[{ label: 'Balances', value: 'balances' }, { label: 'All entries', value: 'entries' }, { label: 'Reconciliation', value: 'reconcile' }]" :content="false" size="xs" />
        <USwitch v-if="tab === 'balances'" v-model="showEmpty" label="Show matters at zero" size="sm" />
      </UDashboardToolbar>
    </template>

    <template #body>
      <div class="grid gap-4 sm:grid-cols-3">
        <UCard>
          <div class="text-sm text-muted">
            Held in trust for clients
          </div>
          <div class="text-2xl font-semibold tabular-nums" data-testid="trust-total">
            {{ formatCents(data?.heldCents ?? 0) }}
          </div>
        </UCard>
        <UCard>
          <div class="text-sm text-muted">
            Matters holding money
          </div>
          <div class="text-2xl font-semibold tabular-nums">
            {{ withMoney }}
          </div>
        </UCard>
        <UCard>
          <div class="text-sm text-muted">
            IOLTA account per the books
          </div>
          <div class="flex items-center gap-2">
            <span class="text-2xl font-semibold tabular-nums">{{ formatCents(data?.bankCents ?? 0) }}</span>
            <UBadge :color="agrees ? 'success' : 'error'" variant="subtle" :label="agrees ? 'Agrees with the ledgers' : 'Does not agree'" />
          </div>
        </UCard>
      </div>

      <DataTable
        v-if="tab === 'balances'"
        name="trust-balances"
        :data="balances"
        :columns="balanceColumns"
        :default-sort="{ id: 'clientName', desc: false }"
        @select="(_e, row) => navigateTo(`/matters/${row.original.matterId}?tab=trust`)"
      >
        <template #matterTitle-cell="{ row }">
          <span class="font-medium text-highlighted">{{ row.original.matterTitle }}</span>
        </template>
        <template #empty>
          <div class="py-10 text-center text-muted">
            {{ data?.balances.length ? 'No matter holds money in trust right now.' : 'Nothing has been held in trust yet. Start with Record deposit.' }}
          </div>
        </template>
      </DataTable>

      <DataTable
        v-else-if="tab === 'entries'"
        name="trust-entries"
        :data="entries?.rows ?? []"
        :columns="entryColumns"
        :default-sort="{ id: 'date', desc: true }"
        @select="(_e, row) => navigateTo(`/matters/${row.original.matterId}?tab=trust`)"
      >
        <template #kind-cell="{ row }">
          <span :class="{ 'line-through text-muted': row.original.reversedById }">{{ TRUST_KIND_LABEL[row.original.kind] }}</span>
          <UBadge v-if="row.original.reversedById" color="neutral" variant="subtle" size="sm" label="Reversed" class="ml-2" />
        </template>
        <template #amountCents-cell="{ row }">
          <span :class="row.original.amountCents < 0 ? 'text-error' : ''">{{ row.original.amountCents < 0 ? '−' : '' }}{{ formatCents(Math.abs(row.original.amountCents)) }}</span>
        </template>
        <template #empty>
          <div class="py-10 text-center text-muted">
            No trust entries yet.
          </div>
        </template>
      </DataTable>

      <div v-if="tab === 'reconcile'" class="space-y-6 max-w-3xl">
        <UCard v-if="openRec">
          <div class="flex flex-wrap items-center gap-3">
            <div class="flex-1">
              <div class="font-medium">
                A reconciliation for the statement ending {{ date(openRec.statementDate) }} is in progress.
              </div>
              <div class="text-sm text-muted">
                Statement balance {{ formatCents(openRec.statementBalanceCents) }}.
              </div>
            </div>
            <UButton label="Continue" trailing-icon="i-lucide-arrow-right" :to="`/trust/reconcile/${openRec.id}`" />
          </div>
        </UCard>
        <UCard v-else>
          <template #header>
            <h2 class="font-semibold">
              Reconcile against a bank statement
            </h2>
            <p class="text-sm text-muted">
              {{ lastRec ? `Reconciled through ${date(lastRec.statementDate)}.` : 'The trust account has not been reconciled here yet.' }}
              Enter the ending date and balance from the IOLTA statement.
            </p>
          </template>
          <form class="flex flex-wrap items-end gap-3" @submit.prevent="startRec">
            <UFormField label="Statement ending date">
              <UInput v-model="recForm.statementDate" type="date" :max="today()" />
            </UFormField>
            <UFormField label="Ending balance on the statement">
              <UInput v-model="recForm.balance" inputmode="decimal" placeholder="0.00">
                <template #leading>
                  <span class="text-muted">$</span>
                </template>
              </UInput>
            </UFormField>
            <UButton type="submit" label="Start" :loading="starting" />
          </form>
        </UCard>

        <UCard :ui="{ body: 'p-0 sm:p-0' }">
          <template #header>
            <h2 class="font-semibold">
              Past reconciliations
            </h2>
          </template>
          <ul v-if="recs?.rows.some(r => r.status === 'completed')" class="divide-y divide-default text-sm">
            <li v-for="r in recs!.rows.filter(r => r.status === 'completed')" :key="r.id">
              <NuxtLink :to="`/trust/reconcile/${r.id}`" class="flex items-center gap-3 px-4 py-3 hover:bg-elevated/50">
                <UIcon name="i-lucide-circle-check" class="size-4 text-success" />
                <span class="flex-1 font-medium">Statement ending {{ date(r.statementDate) }}</span>
                <span class="tabular-nums">{{ formatCents(r.statementBalanceCents) }}</span>
                <UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
              </NuxtLink>
            </li>
          </ul>
          <p v-else class="px-4 py-4 text-sm text-muted">
            None yet.
          </p>
        </UCard>
      </div>

      <TrustEntryModal v-model:open="adding" :kind="kind" @saved="refresh" />
    </template>
  </UDashboardPanel>
</template>
