<script setup lang="ts">
import { EXPENSE_CATEGORIES } from '#shared/time'
import { parseDollars } from '#shared/practice'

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
}

const props = defineProps<{ expense?: ExpenseRow | null, matterId?: string }>()
const emit = defineEmits<{ saved: [], cancel: [] }>()

const { options: matterOptions, load: loadMatters } = useMatterOptions()
const [, { data: vendors }] = await Promise.all([
  loadMatters(),
  useFetch('/api/contacts', { query: { limit: 5000 }, transform: r => r.rows.map(c => ({ id: c.id, displayName: c.displayName })) })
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
const busy = ref(false)
const error = ref('')

const KINDS = [
  { label: 'Hard cost', value: 'hard', description: 'Paid to someone else, such as a filing fee.' },
  { label: 'Soft cost', value: 'soft', description: 'Firm overhead passed on, such as postage.' }
]

async function save() {
  error.value = ''
  const amountCents = parseDollars(form.amount)
  if (!form.matterId) return void (error.value = 'Choose a matter')
  if (!amountCents) return void (error.value = 'Enter an amount')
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
    if (props.expense) await $fetch(`/api/expenses/${props.expense.id}`, { method: 'PATCH', body })
    else await $fetch('/api/expenses', { method: 'POST', body })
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
      <UFormField label="Paid to" hint="Optional">
        <USelectMenu v-model="form.vendorId" :items="vendors ?? []" value-key="id" label-key="displayName" placeholder="Search your contacts" clear class="w-full" />
      </UFormField>
    </div>
    <UFormField label="Description">
      <UTextarea v-model="form.description" :rows="2" autoresize class="w-full" />
    </UFormField>
    <URadioGroup v-model="form.kind" :items="KINDS" variant="card" orientation="horizontal" :ui="{ fieldset: 'grid grid-cols-2 gap-2', item: 'w-full' }" />
    <USwitch v-model="form.billable" label="Bill this to the client" />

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
