<script setup lang="ts">
import { formatCents, parseDollars } from '#shared/practice'

/**
 * Start the books: type what each account held at the start date, and one
 * entry is recorded with the difference placed in Opening balances.
 */
const props = defineProps<{ accounts: { id: string, code: string, name: string, type: string, archived: boolean, systemKey: string | null }[] }>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ saved: [] }>()

const SKIP = ['trust_bank', 'client_trust_funds', 'opening_balances']
const rows = computed(() => props.accounts.filter(a => !a.archived && ['asset', 'liability', 'equity'].includes(a.type) && !SKIP.includes(a.systemKey ?? '')))
const SECTIONS = [{ type: 'asset', title: 'What the firm had' }, { type: 'liability', title: 'What the firm owed' }, { type: 'equity', title: 'Equity' }] as const
const date = ref('')
const amounts = reactive<Record<string, string>>({})
const busy = ref(false)
const error = ref('')
watch(open, (on) => {
  if (!on) return
  error.value = ''
  date.value = `${today().slice(0, 4)}-01-01`
  for (const k of Object.keys(amounts)) delete amounts[k]
})

const cents = (id: string) => parseDollars(amounts[id] ?? '') ?? 0
const assets = computed(() => rows.value.filter(a => a.type === 'asset').reduce((n, a) => n + cents(a.id), 0))
const owed = computed(() => rows.value.filter(a => a.type === 'liability').reduce((n, a) => n + cents(a.id), 0))
const equity = computed(() => rows.value.filter(a => a.type === 'equity').reduce((n, a) => n + cents(a.id), 0))
/** What is left over once the equity typed in is counted. Zero when the figures come from a balance sheet that balances. */
const net = computed(() => assets.value - owed.value - equity.value)

async function save() {
  const opening = props.accounts.find(a => a.systemKey === 'opening_balances')
  if (!opening) return void (error.value = 'The books have no Opening balances account.')
  const lines = rows.value.filter(a => cents(a.id) !== 0).map((a) => {
    // An asset normally holds a debit and a debt a credit; a negative figure goes on the other side.
    const c = cents(a.id)
    const debit = (a.type === 'asset') === (c > 0)
    return { accountId: a.id, debitCents: debit ? Math.abs(c) : 0, creditCents: debit ? 0 : Math.abs(c) }
  })
  if (!lines.length) return void (error.value = 'Type at least one balance.')
  if (net.value !== 0) lines.push({ accountId: opening.id, debitCents: net.value < 0 ? -net.value : 0, creditCents: net.value > 0 ? net.value : 0 })
  busy.value = true
  error.value = ''
  try {
    await $fetch('/api/accounting/entries', { method: 'POST', body: { date: date.value, memo: 'Opening balances', lines } })
    open.value = false
    emit('saved')
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not record the opening balances'
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <UModal v-model:open="open" title="Opening balances" description="What the firm had and owed as the books begin. Use the bank and card statements for the day before the start date." :ui="{ content: 'sm:max-w-xl' }">
    <template #body>
      <form class="space-y-4" @submit.prevent="save">
        <UFormField label="Books begin on">
          <UInput v-model="date" type="date" :max="today()" class="w-48" />
        </UFormField>
        <div v-for="section in SECTIONS" :key="section.type" class="space-y-2">
          <p class="text-xs font-medium uppercase tracking-wide text-muted">
            {{ section.title }}
          </p>
          <div v-for="a in rows.filter(r => r.type === section.type)" :key="a.id" class="grid grid-cols-[1fr_9rem] gap-3 items-center text-sm">
            <span><span class="font-mono text-muted mr-2">{{ a.code }}</span>{{ a.name }}<span v-if="a.type === 'liability'" class="text-muted"> (amount owed)</span></span>
            <UInput v-model="amounts[a.id]" inputmode="decimal" placeholder="0.00" :ui="{ base: 'text-right' }" :aria-label="`Opening balance, ${a.name}`" />
          </div>
        </div>
        <p class="text-sm text-muted">
          Take equity from the balance sheet for the day before the start date: Capital stock as it stands, and everything else the firm has kept (earlier years' profit, less distributions) in Retained earnings. Anything left over, now {{ formatCents(Math.abs(net)) }}{{ net < 0 ? ' short' : '' }}, goes to Opening balances for your accountant to sort out; it should be zero. Trust money is not entered here; it comes in through the Trust screens. A check written before this date that clears afterwards is entered against Opening balances when it shows up at the bank.
        </p>
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <div class="flex justify-end gap-2">
          <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
          <UButton type="submit" label="Record opening balances" :loading="busy" />
        </div>
      </form>
    </template>
  </UModal>
</template>
