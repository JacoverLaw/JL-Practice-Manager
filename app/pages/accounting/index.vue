<script setup lang="ts">
import { formatCents } from '#shared/practice'
import { ACCOUNT_TYPES } from '#shared/accounting'
import type { AccountRow } from '~/components/AccountModal.vue'

definePageMeta({ area: 'accounting' })

const route = useRoute()
const router = useRouter()
const toast = useToast()
const TABS = [{ label: 'Bank', value: 'bank' }, { label: 'Accounts payable', value: 'bills' }, { label: 'Payroll', value: 'payroll' }, { label: 'Accounts', value: 'accounts' }, { label: 'Journal', value: 'journal' }]
// Reports moved to their own section; old links to the Reports tab go there.
if (route.query.tab === 'reports') await navigateTo('/reports', { replace: true })
const tab = ref<'bank' | 'bills' | 'payroll' | 'accounts' | 'journal'>(TABS.some(t => t.value === route.query.tab) ? route.query.tab as any : 'accounts')
watch(tab, t => router.replace({ query: { tab: t } }))

const { data, error, refresh } = await useFetch('/api/accounting')

const loadFailed = computed(() => !!error.value)

// Accounts
const showArchived = ref(false)
const groups = computed(() => ACCOUNT_TYPES.map(t => ({
  ...t,
  accounts: (data.value?.accounts ?? []).filter(a => a.type === t.value && (showArchived.value || !a.archived))
})).filter(g => g.accounts.length))
const inBalance = computed(() => data.value?.debitCents === data.value?.creditCents)
const editing = ref<AccountRow | null>(null)
const accountOpen = ref(false)
function editAccount(a: AccountRow | null) {
  editing.value = a
  accountOpen.value = true
}

// Closing the books
const { user } = useUserSession()
const lockOpen = ref(false)
const lockDate = ref('')
function openLock() {
  lockDate.value = data.value?.lockedThrough ?? ''
  lockOpen.value = true
}
async function setLock(through: string | null) {
  busy.value = true
  try {
    await $fetch('/api/accounting/lock', { method: 'PUT', body: { through } })
    lockOpen.value = false
    toast.add({ title: through ? 'Books closed' : 'Books reopened', color: 'success' })
    await refresh()
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not change this', color: 'error' })
  }
  finally {
    busy.value = false
  }
}
const openingOpen = ref(false)

// Journal
const entryOpen = ref(false)
const SOURCE: Record<string, string> = { trust: 'Trust', payment: 'Payment', manual: 'By hand', bank: 'Bank', bill: 'Expense', payroll: 'Payroll' }
type Entry = NonNullable<typeof data.value>['entries'][number]
const reversing = ref<Entry | null>(null)
const reason = ref('')
const busy = ref(false)
async function reverse() {
  if (!reversing.value || !reason.value.trim()) return
  busy.value = true
  try {
    await $fetch(`/api/accounting/entries/${reversing.value.id}/reverse`, { method: 'POST', body: { reason: reason.value } })
    reversing.value = null
    toast.add({ title: 'Entry reversed', color: 'success' })
    await refresh()
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not reverse this', color: 'error' })
  }
  finally {
    busy.value = false
  }
}
const canReverse = (e: Entry) => e.source === 'manual' && !e.reversesId && !e.reversedById

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string) => day.format(new Date(`${d}T00:00:00Z`))
const money = (cents: number) => cents < 0 ? `(${formatCents(-cents)})` : formatCents(cents)
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Accounting">
        <template #right>
          <UButton v-if="tab === 'accounts'" color="neutral" variant="outline" icon="i-lucide-flag" label="Opening balances" @click="openingOpen = true" />
          <UButton v-if="tab === 'accounts'" icon="i-lucide-plus" label="Add account" @click="editAccount(null)" />
          <UButton v-if="tab === 'journal'" icon="i-lucide-plus" label="New entry" @click="entryOpen = true" />
          <UButton color="neutral" variant="ghost" icon="i-lucide-bar-chart-3" label="Reports" to="/reports" />
          <BooksStatus v-if="data" class="lg:hidden" :closed="data.lockedThrough && date(data.lockedThrough)" :in-balance="inBalance" @lock="openLock" />
        </template>
        <template #tabs>
          <div class="flex items-center">
            <UTabs v-model="tab" :items="TABS" :content="false" variant="link" size="md" class="w-max -mx-3" :ui="SECTION_TABS" />
            <BooksStatus v-if="data" class="ml-auto pb-1.5 hidden lg:flex" :closed="data.lockedThrough && date(data.lockedThrough)" :in-balance="inBalance" @lock="openLock" />
          </div>
        </template>
      </AppNavbar>
    </template>

    <template #body>
      <UAlert
        v-if="loadFailed"
        color="error"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        title="The books could not be loaded."
        :actions="[{ label: 'Try again', color: 'neutral', variant: 'outline', onClick: () => refresh() }]"
      />

      <BankReview v-if="tab === 'bank'" @changed="refresh()" />

      <BillsPanel v-else-if="tab === 'bills'" @changed="refresh()" />

      <PayrollPanel v-else-if="tab === 'payroll'" @changed="refresh()" />

      <div v-else-if="tab === 'accounts' && !loadFailed" class="max-w-3xl space-y-6">
        <USwitch v-model="showArchived" label="Show archived" size="sm" />
        <UCard v-for="g in groups" :key="g.value" :ui="{ body: 'p-0 sm:p-0' }">
          <template #header>
            <h2 class="font-semibold">
              {{ g.plural }}
            </h2>
          </template>
          <ul class="divide-y divide-default text-sm">
            <li v-for="a in g.accounts" :key="a.id" class="flex items-center gap-3 px-4 py-2 hover:bg-elevated/50">
              <NuxtLink :to="`/accounting/accounts/${a.id}`" class="flex flex-1 items-center gap-3 min-w-0">
                <span class="tabular-nums text-muted w-12">{{ a.code }}</span>
                <span class="flex-1 wrap-anywhere" :class="{ 'text-muted line-through': a.archived }">{{ a.name }}</span>
                <span class="tabular-nums font-medium" :class="{ 'text-muted': !a.balanceCents }">{{ money(a.balanceCents) }}</span>
              </NuxtLink>
              <UButton icon="i-lucide-pencil" color="neutral" variant="ghost" size="xs" :aria-label="`Edit ${a.name}`" @click="editAccount(a)" />
            </li>
          </ul>
        </UCard>
        <p class="text-sm text-muted">
          Income and expense balances here are totals since the books began. For a period, see Reports.
        </p>
      </div>

      <div v-else-if="tab === 'journal' && !loadFailed" class="max-w-3xl">
        <UCard :ui="{ body: 'p-0 sm:p-0' }">
          <ul v-if="data?.entries.length" class="divide-y divide-default text-sm">
            <li v-for="e in data.entries" :key="e.id" class="px-4 py-3" :class="{ 'text-muted': e.reversedById || e.reversesId }">
              <div class="flex flex-wrap items-center gap-x-3 gap-y-1 mb-1">
                <span class="text-muted whitespace-nowrap">{{ date(e.date) }}</span>
                <span class="flex-1 basis-48 font-medium text-highlighted" :class="{ 'line-through': e.reversedById }">{{ e.memo }}</span>
                <UBadge v-if="e.reversedById" color="neutral" variant="subtle" size="sm" label="Reversed" />
                <UBadge v-else-if="e.reversesId" color="neutral" variant="subtle" size="sm" label="Reversal" />
                <UBadge color="neutral" variant="outline" size="sm" :label="SOURCE[e.source] ?? e.source" />
                <UTooltip v-if="canReverse(e)" text="Reverse this entry">
                  <UButton icon="i-lucide-undo-2" color="neutral" variant="ghost" size="xs" aria-label="Reverse this entry" @click="reason = ''; reversing = e" />
                </UTooltip>
              </div>
              <div v-for="(l, i) in e.lines" :key="i" class="flex gap-3 text-muted" :class="{ 'pl-6': l.creditCents > 0 }">
                <span class="flex-1">{{ l.code }} {{ l.account }}</span>
                <span class="w-20 sm:w-24 text-right tabular-nums">{{ l.debitCents ? formatCents(l.debitCents) : '' }}</span>
                <span class="w-20 sm:w-24 text-right tabular-nums">{{ l.creditCents ? formatCents(l.creditCents) : '' }}</span>
              </div>
            </li>
          </ul>
          <p v-else class="px-4 py-6 text-sm text-muted">
            Nothing has been entered in the books yet. Trust activity and invoice payments appear here by themselves.
          </p>
        </UCard>
      </div>

      <AccountModal v-model:open="accountOpen" :account="editing" @saved="refresh()" />
      <JournalEntryModal v-model:open="entryOpen" :accounts="data?.accounts ?? []" @saved="refresh()" />
      <OpeningBalancesModal v-model:open="openingOpen" :accounts="data?.accounts ?? []" @saved="refresh()" />
      <UModal v-model:open="lockOpen" title="Close the books" description="Nothing dated on or before the closing date can be added, changed or undone. Do this after reconciling a period, or once your accountant has the year's figures.">
        <template #body>
          <form class="space-y-4" @submit.prevent="setLock(lockDate || null)">
            <UFormField label="Closed through">
              <UInput v-model="lockDate" type="date" :max="today()" class="w-48" :disabled="user?.role !== 'owner'" />
            </UFormField>
            <p v-if="user?.role !== 'owner'" class="text-sm text-muted">
              Only the owner can close or reopen the books.
            </p>
            <div v-else class="flex items-center gap-2">
              <UButton v-if="data?.lockedThrough" color="neutral" variant="ghost" icon="i-lucide-lock-open" label="Reopen everything" :disabled="busy" @click="setLock(null)" />
              <span class="flex-1" />
              <UButton color="neutral" variant="ghost" label="Cancel" @click="lockOpen = false" />
              <UButton type="submit" label="Close the books" :loading="busy" :disabled="!lockDate" />
            </div>
          </form>
        </template>
      </UModal>
      <UModal :open="!!reversing" title="Reverse this entry" description="The entry stays in the journal and a matching reversal is added today." @update:open="v => { if (!v) reversing = null }">
        <template #body>
          <form class="space-y-4" @submit.prevent="reverse">
            <UFormField label="Why is it being reversed?">
              <UInput v-model="reason" class="w-full" />
            </UFormField>
            <div class="flex justify-end gap-2">
              <UButton color="neutral" variant="ghost" label="Cancel" @click="reversing = null" />
              <UButton type="submit" color="error" label="Reverse entry" :loading="busy" :disabled="!reason.trim()" />
            </div>
          </form>
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
