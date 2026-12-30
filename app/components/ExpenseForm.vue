<script setup lang="ts">
import { EXPENSE_CATEGORIES } from '#shared/time'
import { parseDollars } from '#shared/practice'
import { canAccess } from '#shared/roles'
import { clientCostAccount } from '#shared/billing'
import { expenseBillBlock } from '#shared/bills'
import type { ExpenseFileMeta, ExpenseScan } from '#shared/expenseFiles'

/**
 * Changes a cost on a matter that is not tied to a vendor's expense record:
 * a soft cost, or an older or bank-entered one. New expenses, and those owed
 * to a vendor, open in the expense window instead.
 */
export interface ExpenseRow {
  id: string
  matterId: string
  incurredOn: string
  amountCents: number
  description: string
  category: string | null
  kind: 'hard' | 'soft'
  billable: boolean
  vendorId: string | null
  billStatus?: 'open' | 'waiting' | 'paid' | null
  billId?: string | null
  invoiceId?: string | null
  fromClio?: boolean
  fromBank?: boolean
  fromBillPayment?: boolean
  files?: ExpenseFileMeta[]
}

const props = defineProps<{ expense?: ExpenseRow | null, matterId?: string }>()
const emit = defineEmits<{ saved: [], cancel: [] }>()

const { options: matterOptions, load: loadMatters } = useMatterOptions()
const [, { data: vendors }] = await Promise.all([
  loadMatters(),
  // Vendors first: they are who an expense is usually paid to.
  useFetch('/api/contacts', { query: { limit: 5000 }, transform: r => [...r.rows].sort((a, b) => Number(b.isVendor) - Number(a.isVendor)).map(c => ({ id: c.id, displayName: c.displayName })) })
])

const form = reactive({
  matterId: props.expense?.matterId ?? props.matterId,
  incurredOn: props.expense?.incurredOn ?? today(),
  amount: props.expense ? (props.expense.amountCents / 100).toFixed(2) : '',
  description: props.expense?.description ?? '',
  category: props.expense?.category ?? undefined as string | undefined,
  kind: props.expense?.kind ?? 'hard' as 'hard' | 'soft',
  billable: props.expense?.billable ?? true,
  vendorId: props.expense?.vendorId ?? undefined as string | undefined
})

// Also enter it as a bill to pay, for a cost the vendor has billed but the firm has not paid yet.
const { user } = useUserSession()
const mayBill = computed(() => !!user.value?.role && canAccess(user.value.role, 'accounting'))
// An existing expense can become a bill too, unless its money has already gone out.
const billBlock = computed(() => props.expense
  ? expenseBillBlock({ billStatus: props.expense.billStatus ?? null, fromBank: !!props.expense.fromBank, fromBillPayment: !!props.expense.fromBillPayment })
  : null)
const canBill = computed(() => mayBill.value && !billBlock.value)
const bill = reactive({ on: false, number: '', dueOn: '', accountId: undefined as string | undefined })
const billAccounts = ref<{ id: string, label: string, systemKey: string | null }[]>([])
// A hard cost the client will repay is an advance; anything else on a matter is the firm's expense.
const usual = () => billAccounts.value.find(a => a.systemKey === clientCostAccount(form))?.id
const chosen = ref(false)
watch(() => bill.on, async (on) => {
  if (!on || billAccounts.value.length) return
  const { ledger } = await $fetch('/api/bills', { query: { status: 'open' } })
  billAccounts.value = ledger
    .filter(a => a.type === 'expense' || a.systemKey === 'client_costs_advanced')
    .sort((a, b) => a.code.localeCompare(b.code))
    .map(a => ({ id: a.id, label: `${a.code} ${a.name}`, systemKey: a.systemKey }))
  bill.accountId = usual()
})
watch(() => [form.kind, form.billable], () => {
  if (!chosen.value) bill.accountId = usual()
})
const busy = ref(false)
const error = ref('')
watch(() => form.vendorId, () => error.value = '')

// Receipts and vendor invoices, kept on the expense at once.
const files = ref<ExpenseFileMeta[]>([...(props.expense?.files ?? [])])
function applyScan(r: ExpenseScan) {
  const notes: string[] = []
  if (r.incurredOn) form.incurredOn = r.incurredOn
  if (r.amountCents) form.amount = (r.amountCents / 100).toFixed(2)
  if (r.description) form.description = r.description
  if (r.category) form.category = r.category
  if (r.vendorId) form.vendorId = r.vendorId
  else if (r.vendorName) notes.push(`The vendor, ${r.vendorName}, is not in your contacts. Add them under Contacts to choose them as Paid to.`)
  if (r.invoiceNumber) bill.number = r.invoiceNumber
  if (r.dueOn) bill.dueOn = r.dueOn
  if (r.alreadyPaid === true) notes.push('The document shows it has been paid.')
  else if (r.alreadyPaid === false && canBill.value && !bill.on) notes.push('It asks for payment. If the firm has not paid it yet, switch on Not paid yet below; its number and due date are filled in.')
  return notes
}

const KINDS = [
  { label: 'Hard cost', value: 'hard', description: 'Paid to someone else, such as a filing fee.' },
  { label: 'Soft cost', value: 'soft', description: 'Firm overhead passed on, such as postage.' }
]

async function save() {
  error.value = ''
  const amountCents = parseDollars(form.amount)
  if (!form.matterId) return void (error.value = 'Choose a matter')
  if (!amountCents) return void (error.value = 'Enter an amount')
  if (bill.on && !form.vendorId) return void (error.value = 'Choose who it is paid to, so it can be paid')
  busy.value = true
  try {
    const body = {
      matterId: form.matterId,
      incurredOn: form.incurredOn,
      amountCents,
      description: form.description,
      category: form.category ?? null,
      kind: form.kind,
      billable: form.billable,
      vendorId: form.vendorId ?? null
    }
    const asBill = bill.on ? { number: bill.number || null, dueOn: bill.dueOn || null, accountId: bill.accountId ?? null } : null
    if (props.expense) await $fetch(`/api/expenses/${props.expense.id}`, { method: 'PATCH', body: { ...body, bill: asBill } })
    else await $fetch('/api/expenses', { method: 'POST', body: { ...body, bill: asBill } })
    emit('saved')
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save the expense'
  }
  finally {
    busy.value = false
  }
}

const confirmDelete = ref(false)
async function remove() {
  busy.value = true
  try {
    await $fetch(`/api/expenses/${props.expense!.id}`, { method: 'DELETE' })
    emit('saved')
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not delete the expense'
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <form class="space-y-4" @submit.prevent="save">
    <ExpenseFiles v-model="files" v-model:error="error" :owner="expense ? { expenseId: expense.id } : null" :apply="applyScan" />
    <UFormField label="Matter">
      <PickOrAdd v-model="form.matterId" kind="matter" :items="matterOptions" :filter-fields="MATTER_FILTER_FIELDS" placeholder="Choose a matter" icon="i-lucide-briefcase" class="w-full" />
    </UFormField>
    <div class="grid grid-cols-2 gap-3">
      <UFormField label="Date">
        <UInput v-model="form.incurredOn" type="date" class="w-full" />
      </UFormField>
      <UFormField label="Amount">
        <UInput v-model="form.amount" inputmode="decimal" placeholder="0.00" class="w-full">
          <template #leading>
            <span class="text-muted">$</span>
          </template>
        </UInput>
      </UFormField>
    </div>
    <div class="grid grid-cols-2 gap-3">
      <UFormField label="Category">
        <USelectMenu v-model="form.category" :items="(EXPENSE_CATEGORIES as readonly string[] as string[])" placeholder="Choose" clear class="w-full" />
      </UFormField>
      <UFormField label="Paid to" :hint="bill.on ? undefined : 'Optional'" :required="bill.on">
        <PickOrAdd v-model="form.vendorId" kind="vendor" :items="vendors ?? []" label-key="displayName" placeholder="Search your contacts" clear class="w-full" />
      </UFormField>
    </div>
    <UFormField label="Description">
      <UTextarea v-model="form.description" :rows="2" autoresize class="w-full" />
    </UFormField>
    <URadioGroup v-model="form.kind" :items="KINDS" variant="card" orientation="horizontal" :ui="{ fieldset: 'grid grid-cols-2 gap-2', item: 'w-full' }" />
    <USwitch v-model="form.billable" label="Bill this to the client" />

    <div v-if="canBill" class="space-y-3">
      <USwitch v-model="bill.on" label="Not paid yet" description="The vendor has billed the firm and is still owed. It shows in Accounts payable until it is paid." />
      <UAlert v-if="bill.on && expense" color="warning" variant="subtle" icon="i-lucide-triangle-alert" title="Only if the firm has not paid it yet" description="If the charge is already on the Bank tab or in the books, marking it unpaid would count the cost twice. When the payment shows up on the Bank tab, it is offered there to match." />
      <p v-if="bill.on && expense" class="text-sm text-muted">
        {{ expense.fromClio ? 'This cost came from Clio, which does not tell the app if it was paid. Check Funds Out in Clio Accounting first. Deleting it from Accounts payable later keeps this cost on the matter.' : 'Deleting it from Accounts payable later deletes this expense with it.' }}
      </p>
      <div v-if="bill.on" class="rounded-md border border-default p-3 space-y-3">
        <div class="grid grid-cols-2 gap-3">
          <UFormField label="Their invoice number" hint="Optional">
            <UInput v-model="bill.number" class="w-full" />
          </UFormField>
          <UFormField label="Due" hint="Optional">
            <UInput v-model="bill.dueOn" type="date" class="w-full" />
          </UFormField>
        </div>
        <UFormField label="Account in the books">
          <PickOrAdd v-model="bill.accountId" kind="account" :items="billAccounts" placeholder="Choose an account" class="w-full" @update:model-value="chosen = true" />
        </UFormField>
      </div>
    </div>
    <p v-else-if="mayBill && billBlock" class="text-sm text-muted">
      <UIcon name="i-lucide-info" class="align-text-bottom" /> {{ billBlock }}
    </p>

    <UAlert v-if="error" color="error" variant="subtle" :title="error" />

    <div class="flex items-center gap-2">
      <template v-if="expense">
        <UButton v-if="!confirmDelete" color="error" variant="ghost" icon="i-lucide-trash-2" label="Delete" @click="confirmDelete = true" />
        <UButton v-else color="error" variant="soft" label="Yes, delete it" :loading="busy" @click="remove" />
      </template>
      <span class="flex-1" />
      <UButton color="neutral" variant="ghost" label="Cancel" @click="emit('cancel')" />
      <UButton type="submit" :label="expense ? 'Save changes' : 'Add expense'" :loading="busy" />
    </div>
  </form>
</template>
