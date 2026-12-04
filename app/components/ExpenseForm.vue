<script setup lang="ts">
import { EXPENSE_CATEGORIES } from '#shared/time'
import { parseDollars } from '#shared/practice'
import { canAccess } from '#shared/roles'
import { clientCostAccount } from '#shared/billing'
import { expenseBillBlock } from '#shared/bills'
import { EXPENSE_FILE_MAX_BYTES, type ExpenseFileMeta, type ExpenseScan } from '#shared/expenseFiles'

/** Add or edit an expense on a matter. */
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
  billStatus?: 'open' | 'paid' | null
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
// An existing expense can become a bill too, unless its money has already gone out (or it is Clio history).
const billBlock = computed(() => props.expense
  ? expenseBillBlock({ billStatus: props.expense.billStatus ?? null, fromClio: !!props.expense.fromClio, fromBank: !!props.expense.fromBank, fromBillPayment: !!props.expense.fromBillPayment })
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

// Receipts and vendor invoices. On an expense already saved a file is kept at once; on a new one it waits for Add expense.
const files = ref<ExpenseFileMeta[]>([...(props.expense?.files ?? [])])
const fileInput = ref<HTMLInputElement>()
const uploading = ref(false)
const { data: scanner } = await useFetch('/api/expense-files/scanner', { key: 'expense-scanner', default: () => ({ ready: false }) })
async function upload(list: FileList | null) {
  if (!list?.length) return
  error.value = ''
  uploading.value = true
  try {
    for (const file of Array.from(list)) {
      if (file.size > EXPENSE_FILE_MAX_BYTES) throw new Error(`${file.name} is too large. Use a file under 20 MB.`)
      const body = new FormData()
      body.append('file', file)
      if (props.expense) body.append('expenseId', props.expense.id)
      files.value.push(await $fetch<ExpenseFileMeta>('/api/expense-files', { method: 'POST', body }))
    }
    // A new expense with nothing filled in yet is read straight away.
    if (!props.expense && scanner.value.ready && !form.amount && files.value.length === 1) await scan(files.value[0]!)
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || e?.message || 'Could not attach the file'
  }
  finally {
    uploading.value = false
    if (fileInput.value) fileInput.value.value = ''
  }
}
async function removeFile(f: ExpenseFileMeta) {
  error.value = ''
  try {
    await $fetch(`/api/expense-files/${f.id}` as string, { method: 'DELETE' })
    files.value = files.value.filter(x => x.id !== f.id)
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not remove the file'
  }
}
const sizeOf = (n: number) => n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`

const scanning = ref<string | null>(null)
const scanned = ref<{ fileName: string, notes: string[] } | null>(null)
async function scan(f: ExpenseFileMeta) {
  error.value = ''
  scanned.value = null
  scanning.value = f.id
  try {
    const r = await $fetch<ExpenseScan>(`/api/expense-files/${f.id}/scan`, { method: 'POST' })
    const notes: string[] = []
    if (r.notAnExpense) notes.push('This does not look like a receipt or an invoice, so check everything.')
    if (r.incurredOn) form.incurredOn = r.incurredOn
    if (r.amountCents) form.amount = (r.amountCents / 100).toFixed(2)
    if (r.foreignCurrency) notes.push(`The total is in ${r.foreignCurrency}. Enter the dollar amount the firm was charged.`)
    if (r.description) form.description = r.description
    if (r.category) form.category = r.category
    if (r.vendorId) form.vendorId = r.vendorId
    else if (r.vendorName) notes.push(`The vendor, ${r.vendorName}, is not in your contacts. Add them under Contacts to choose them as Paid to.`)
    if (r.invoiceNumber) bill.number = r.invoiceNumber
    if (r.dueOn) bill.dueOn = r.dueOn
    if (r.alreadyPaid === true) notes.push('The document shows it has been paid.')
    else if (r.alreadyPaid === false && canBill.value && !bill.on) notes.push(`It asks for payment${r.dueOn ? ` by ${new Date(`${r.dueOn}T12:00:00`).toLocaleDateString('en-US', { dateStyle: 'medium' })}` : ''}. If the firm has not paid it yet, switch on the bill to pay below; its number and due date are filled in.`)
    if (r.matterReference) notes.push(`Reference on the document: ${r.matterReference}. Check the matter.`)
    scanned.value = { fileName: f.fileName, notes }
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not scan the document'
  }
  finally {
    scanning.value = null
  }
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
  if (bill.on && !form.vendorId) return void (error.value = 'Choose who it is paid to, so the bill has a vendor')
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
      vendorId: form.vendorId ?? null,
      fileIds: props.expense ? [] : files.value.map(f => f.id)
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
    <div class="rounded-md border border-dashed border-default p-3 space-y-2">
      <div class="flex items-center gap-2">
        <UIcon name="i-lucide-paperclip" class="size-4 text-muted" />
        <span class="text-sm font-medium flex-1">Receipt or invoice</span>
        <input ref="fileInput" type="file" class="hidden" multiple accept="application/pdf,image/jpeg,image/png,image/webp,.pdf,.jpg,.jpeg,.png,.webp" @change="upload(($event.target as HTMLInputElement).files)">
        <UButton color="neutral" variant="outline" size="xs" icon="i-lucide-upload" :label="files.length ? 'Attach another' : 'Attach a file'" :loading="uploading" @click="fileInput?.click()" />
      </div>
      <p v-if="!files.length" class="text-xs text-muted">
        A PDF or a photo, up to 20 MB.<template v-if="scanner.ready">
          {{ expense ? 'Press Scan to fill in the details below from it.' : 'It is read and the details below filled in for you to check.' }}
        </template>
      </p>
      <ul v-else class="space-y-1">
        <li v-for="f in files" :key="f.id" class="flex items-center gap-2 text-sm">
          <UIcon :name="f.contentType === 'application/pdf' ? 'i-lucide-file-text' : 'i-lucide-image'" class="size-4 text-muted shrink-0" />
          <a :href="`/api/expense-files/${f.id}`" target="_blank" rel="noopener" class="text-primary hover:underline truncate min-w-0">{{ f.fileName }}</a>
          <span class="text-xs text-muted shrink-0">{{ sizeOf(f.sizeBytes) }}</span>
          <span class="flex-1" />
          <UButton v-if="scanner.ready" color="neutral" variant="ghost" size="xs" icon="i-lucide-scan-text" label="Scan and fill in" :loading="scanning === f.id" :disabled="!!scanning" @click="scan(f)" />
          <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-x" :aria-label="`Remove ${f.fileName}`" @click="removeFile(f)" />
        </li>
      </ul>
      <UAlert v-if="scanned" color="info" variant="subtle" icon="i-lucide-sparkles" :title="`Filled in from ${scanned.fileName}. Check each field before saving.`" :close="true" @update:open="scanned = null">
        <template v-if="scanned.notes.length" #description>
          <ul class="list-disc ml-4 space-y-0.5">
            <li v-for="n in scanned.notes" :key="n">
              {{ n }}
            </li>
          </ul>
        </template>
      </UAlert>
      <p v-if="scanning" class="text-xs text-muted">
        Reading the document. This takes a few seconds.
      </p>
    </div>
    <UFormField label="Matter">
      <USelectMenu v-model="form.matterId" :items="matterOptions" :filter-fields="MATTER_FILTER_FIELDS" value-key="id" placeholder="Choose a matter" icon="i-lucide-briefcase" class="w-full" />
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
        <USelectMenu v-model="form.vendorId" :items="vendors ?? []" value-key="id" label-key="displayName" placeholder="Search your contacts" clear class="w-full" />
      </UFormField>
    </div>
    <UFormField label="Description">
      <UTextarea v-model="form.description" :rows="2" autoresize class="w-full" />
    </UFormField>
    <URadioGroup v-model="form.kind" :items="KINDS" variant="card" orientation="horizontal" :ui="{ fieldset: 'grid grid-cols-2 gap-2', item: 'w-full' }" />
    <USwitch v-model="form.billable" label="Bill this to the client" />

    <div v-if="canBill" class="space-y-3">
      <USwitch v-model="bill.on" :label="expense ? 'Make this a bill to pay' : 'Also add as a bill to pay'" description="For a cost the vendor has billed and the firm has not paid yet. It shows under Accounting, Bills until it is paid." />
      <UAlert v-if="bill.on && expense" color="warning" variant="subtle" icon="i-lucide-triangle-alert" title="Only if the firm has not paid it yet" description="If this charge was already paid and categorized on the Bank tab or entered in the books, a bill would count the cost twice. When the payment shows up on the Bank tab, use Record payment on it instead of categorizing it. Voiding the bill later deletes this expense with it." />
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
          <USelectMenu v-model="bill.accountId" :items="billAccounts" value-key="id" placeholder="Choose an account" class="w-full" @update:model-value="chosen = true" />
        </UFormField>
      </div>
    </div>
    <p v-else-if="expense?.billStatus" class="text-sm text-muted">
      <UIcon name="i-lucide-file-text" class="align-text-bottom" /> This expense is also a bill to pay, {{ expense.billStatus === 'paid' ? 'now paid' : 'not yet paid' }}. Changing the amount here changes the bill.
    </p>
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
