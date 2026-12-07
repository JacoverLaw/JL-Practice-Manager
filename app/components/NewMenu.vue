<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import { canAccess, type Area } from '#shared/roles'

/**
 * The "New" button in the top bar of every page, beside the timers: one place
 * to start any record. Each choice opens the same form its own page uses,
 * so nothing here saves anything on its own. Key: N opens the list.
 */
const { user } = useUserSession()
const route = useRoute()
const toast = useToast()
const { startFor } = useTimers()
const { options: matterOptions, load: loadMatters } = useMatterOptions()
/** Bumped after a save so open lists (time, expenses) reload. */
const timeChanged = useState('time-changed', () => 0)

const open = ref(false)
const can = (area: Area) => !!user.value && canAccess(user.value.role, area)

type Form = 'time' | 'contact' | 'invoice' | 'expense' | 'bill' | 'deposit' | 'disbursement' | 'journal'
const form = ref<Form | null>(null)
const show = (f: Form) => { form.value = f }
const isOpen = (f: Form) => computed({ get: () => form.value === f, set: (v: boolean) => { if (!v && form.value === f) form.value = null } })
const timeOpen = isOpen('time')
const contactOpen = isOpen('contact')
const invoiceOpen = isOpen('invoice')
const expenseOpen = isOpen('expense')
const billOpen = isOpen('bill')
const depositOpen = isOpen('deposit')
const disbursementOpen = isOpen('disbursement')
const journalOpen = isOpen('journal')

/** The matter of the page you are on, so a new entry starts there. */
const pageMatter = computed(() => route.path.match(/^\/matters\/([0-9a-f-]{36})/)?.[1])

async function guard(fn: () => Promise<unknown>) {
  try { await fn() }
  catch (e: any) { toast.add({ title: e?.data?.statusMessage || 'That did not work', color: 'error' }) }
}

const items = computed<DropdownMenuItem[][]>(() => ([
  [
    can('practice') && { label: 'Time entry', icon: 'i-lucide-clock', onSelect: () => show('time') },
    can('practice') && { label: 'Timer', icon: 'i-lucide-timer', onSelect: () => guard(() => startFor(pageMatter.value ?? null)) },
    can('accounting') && { label: 'Expense on a matter', icon: 'i-lucide-receipt', onSelect: () => show('expense') }
  ],
  [
    can('practice') && { label: 'Matter', icon: 'i-lucide-briefcase', to: '/matters/new' },
    can('practice') && { label: 'Contact', icon: 'i-lucide-user-plus', onSelect: () => show('contact') },
    can('practice') && { label: 'Prospect', icon: 'i-lucide-inbox', to: '/intake?new=1' }
  ],
  [
    can('billing') && can('practice') && { label: 'Invoice', icon: 'i-lucide-file-text', onSelect: () => show('invoice') },
    can('accounting') && { label: 'Bill or firm expense', icon: 'i-lucide-file-input', onSelect: () => show('bill') },
    can('trust') && { label: 'Trust deposit', icon: 'i-lucide-arrow-down-to-line', onSelect: () => show('deposit') },
    can('trust') && { label: 'Trust payment', icon: 'i-lucide-arrow-up-from-line', onSelect: () => show('disbursement') },
    can('accounting') && { label: 'Journal entry', icon: 'i-lucide-book-open', onSelect: () => show('journal') }
  ]
] as (DropdownMenuItem | false)[][]).map(g => g.filter((i): i is DropdownMenuItem => !!i)).filter(g => g.length))

defineShortcuts({ n: () => { if (items.value.length) open.value = !open.value } })

/** After a save, lists on the page you are on reload to show it. */
function changed() {
  timeChanged.value++
  refreshNuxtData()
}
function savedTime() {
  form.value = null
  changed()
  toast.add({ title: 'Time saved', color: 'success' })
}
function savedContact(c: { id: string, displayName: string }) {
  form.value = null
  toast.add({ title: `${c.displayName} added`, color: 'success' })
  navigateTo(`/contacts/${c.id}`)
}
function done(message: string) {
  changed()
  toast.add({ title: message, color: 'success' })
}

// A new invoice is a draft of everything unbilled on one matter.
const invoiceMatter = ref<string | undefined>()
const invoiceBusy = ref(false)
watch(invoiceOpen, (v) => {
  if (!v) return
  invoiceMatter.value = pageMatter.value
  loadMatters().catch(() => {})
})
async function startInvoice() {
  if (!invoiceMatter.value) return
  invoiceBusy.value = true
  await guard(async () => {
    const inv = await $fetch<{ id: string }>('/api/invoices', { method: 'POST', body: { matterId: invoiceMatter.value } })
    form.value = null
    await navigateTo(`/billing/${inv.id}`)
  })
  invoiceBusy.value = false
}

// The journal entry form needs the chart of accounts.
const accounts = ref<{ id: string, code: string, name: string, archived: boolean, systemKey: string | null }[]>([])
watch(journalOpen, async (v) => {
  if (v && !accounts.value.length) await guard(async () => { accounts.value = (await $fetch<{ accounts: typeof accounts.value }>('/api/accounting')).accounts })
})
</script>

<template>
  <template v-if="items.length">
    <UDropdownMenu v-model:open="open" :items="items" :content="{ align: 'end', sideOffset: 6 }">
      <UButton icon="i-lucide-plus" color="neutral" variant="outline" aria-label="New" aria-keyshortcuts="n">
        <span class="hidden sm:inline">New</span>
      </UButton>
    </UDropdownMenu>

    <UModal v-model:open="timeOpen" title="Add time" description="Time is billed at the matter's hourly rate.">
      <template #body>
        <TimeEntryForm v-if="timeOpen" :matter-id="pageMatter" @saved="savedTime" @cancel="form = null" />
      </template>
    </UModal>

    <UModal v-model:open="contactOpen" title="New contact" description="Add a person or a company.">
      <template #body>
        <ContactForm v-if="contactOpen" @saved="savedContact" @cancel="form = null" />
      </template>
    </UModal>

    <UModal v-model:open="invoiceOpen" title="New invoice" description="Starts a draft with everything unbilled on the matter. You can change it before it goes out.">
      <template #body>
        <form class="space-y-4" @submit.prevent="startInvoice">
          <UFormField label="Matter">
            <USelectMenu
              v-model="invoiceMatter" :items="matterOptions" value-key="id" label-key="label"
              :filter-fields="MATTER_FILTER_FIELDS" placeholder="Choose a matter" icon="i-lucide-briefcase" class="w-full"
            />
          </UFormField>
          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" label="Cancel" @click="form = null" />
            <UButton type="submit" label="Start draft" :loading="invoiceBusy" :disabled="!invoiceMatter" />
          </div>
        </form>
      </template>
    </UModal>

    <ExpenseModal v-if="expenseOpen" v-model:open="expenseOpen" :bill-id="null" :matter-id="pageMatter" start="client" @done="done" />
    <ExpenseModal v-if="billOpen" v-model:open="billOpen" :bill-id="null" start="firm" @done="done" />
    <TrustEntryModal v-if="depositOpen" v-model:open="depositOpen" kind="deposit" :matter-id="pageMatter" @saved="done('Trust deposit recorded')" />
    <TrustEntryModal v-if="disbursementOpen" v-model:open="disbursementOpen" kind="disbursement" :matter-id="pageMatter" @saved="done('Trust payment recorded')" />
    <JournalEntryModal v-if="journalOpen && accounts.length" v-model:open="journalOpen" :accounts="accounts" @saved="done('Entry posted')" />
  </template>
</template>
