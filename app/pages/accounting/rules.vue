<script setup lang="ts">
import { formatCents } from '#shared/practice'
import { describeRule } from '#shared/bank'
import type { BankRuleDraft } from '~/components/BankRuleModal.vue'

definePageMeta({ area: 'accounting' })

/** Every bank rule in one list, to look over, change, switch off or delete. */
interface Rule {
  id: string, contains: string, textMatch: BankRuleDraft['textMatch'], direction: BankRuleDraft['direction'], minCents: number | null, maxCents: number | null, active: boolean
  bankAccountId: string | null, bankAccount: string | null, payeeId: string | null, payee: string | null, accountId: string, accountCode: string, accountName: string, waiting: number
}
const toast = useToast()
const { data: rules, refresh } = await useFetch<Rule[]>('/api/bank/rules', { default: () => [] })
const { data: setup, refresh: refreshSetup } = await useFetch('/api/bank')

const accounts = computed(() => (setup.value?.ledger ?? [])
  .filter(a => !a.archived && a.systemKey !== 'trust_bank' && a.systemKey !== 'client_trust_funds')
  .map(a => ({ id: a.id, label: `${a.code} ${a.name}` })))

const q = ref('')
const show = ref<'all' | 'on' | 'off'>('all')
const listed = computed(() => {
  const term = q.value.trim().toLowerCase()
  return rules.value
    .filter(r => show.value === 'all' || (show.value === 'on') === r.active)
    .filter(r => !term || `${r.contains} ${r.accountCode} ${r.accountName} ${r.payee ?? ''} ${r.bankAccount ?? ''}`.toLowerCase().includes(term))
})
const when = (r: Rule) => describeRule(r, formatCents)

const editing = ref<Partial<BankRuleDraft> | null>(null)
const modalOpen = ref(false)
function edit(r: Rule | null) {
  editing.value = r ? { ...r } : { direction: 'out' }
  modalOpen.value = true
}
async function toggle(r: Rule) {
  const { id, contains, textMatch, direction, minCents, maxCents, bankAccountId, accountId, payeeId } = r
  try {
    await $fetch(`/api/bank/rules/${id}`, { method: 'PUT', body: { contains, textMatch, direction, minCents, maxCents, bankAccountId, accountId, payeeId, active: !r.active } })
    await refresh()
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not change the rule', color: 'error' })
  }
}
</script>

<template>
  <UDashboardPanel id="bank-rules">
    <template #header>
      <AppNavbar title="Bank rules">
        <template #leading>
          <UButton icon="i-lucide-arrow-left" color="neutral" variant="ghost" to="/accounting?tab=bank" aria-label="Back to the bank" />
        </template>
        <template #right>
          <UButton icon="i-lucide-plus" label="New rule" @click="edit(null)" />
        </template>
      </AppNavbar>
    </template>

    <template #body>
      <div class="max-w-5xl space-y-4">
        <p class="text-sm text-muted">
          A rule suggests an account, and a payee if you give one, for bank and card lines that meet all of its conditions. Suggestions are only offered; nothing is entered until you accept it on the Bank tab. When several rules fit a line, the most particular one wins: the longest text, then one tied to a bank account, then the narrowest amount range.
        </p>

        <div class="flex flex-wrap items-center gap-3">
          <UInput v-model="q" icon="i-lucide-search" placeholder="Search text, account or payee" size="sm" class="w-64" aria-label="Search rules" />
          <UTabs v-model="show" :items="[{ label: 'All', value: 'all' }, { label: 'On', value: 'on' }, { label: 'Off', value: 'off' }]" :content="false" size="xs" />
          <span class="flex-1" />
          <span class="text-xs text-muted">{{ rules.length }} {{ rules.length === 1 ? 'rule' : 'rules' }}</span>
        </div>

        <UCard :ui="{ body: 'p-0 sm:p-0' }">
          <div v-if="listed.length" class="text-sm">
            <div class="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_6rem_4.5rem_2.5rem] gap-x-4 items-center px-4 h-9 border-b border-default bg-elevated/50 text-xs font-medium uppercase tracking-wide text-muted">
              <span>When a line</span>
              <span>Suggest</span>
              <span class="text-right">Waiting</span>
              <span>On</span>
              <span />
            </div>
            <div
              v-for="r in listed"
              :key="r.id"
              class="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_6rem_4.5rem_2.5rem] gap-x-4 items-center px-4 py-2.5 border-b border-default last:border-b-0 hover:bg-elevated/50 cursor-pointer"
              :class="r.active ? '' : 'opacity-60'"
              @click="edit(r)"
            >
              <span class="min-w-0 truncate" :title="when(r)">{{ when(r) }}</span>
              <span class="min-w-0">
                <span class="block truncate">{{ r.accountCode }} {{ r.accountName }}</span>
                <span v-if="r.payee" class="block text-xs text-muted truncate">{{ r.payee }}</span>
              </span>
              <span class="text-right tabular-nums text-muted" :title="`Lines waiting for review that this rule is suggesting for`">{{ r.waiting || '—' }}</span>
              <span @click.stop>
                <USwitch :model-value="r.active" size="sm" :aria-label="r.active ? 'Switch rule off' : 'Switch rule on'" @update:model-value="toggle(r)" />
              </span>
              <UButton icon="i-lucide-pencil" color="neutral" variant="ghost" size="xs" aria-label="Edit rule" @click.stop="edit(r)" />
            </div>
          </div>
          <div v-else class="flex flex-col items-center text-center gap-2 py-14 px-4">
            <UIcon name="i-lucide-list-filter" class="size-9 text-muted" />
            <p class="font-medium">
              {{ rules.length ? 'No rules match.' : 'No rules yet.' }}
            </p>
            <p v-if="!rules.length" class="text-sm text-muted">
              Add one here, or tick "Remember" when you enter a line on the Bank tab.
            </p>
          </div>
        </UCard>
      </div>

      <BankRuleModal
        v-model:open="modalOpen" :rule="editing" :accounts="accounts" :payees="setup?.payees ?? []" :bank-accounts="setup?.accounts ?? []"
        @saved="refresh()" @removed="refresh()" @added="refreshSetup()"
      />
    </template>
  </UDashboardPanel>
</template>
