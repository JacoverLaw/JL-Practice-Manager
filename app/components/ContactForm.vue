<script setup lang="ts">
import { splitPersonName } from '#shared/pickers'

/** Create or edit a contact. Emits the saved record; the parent decides what to do next. */
interface ContactRecord {
  id: string
  type: 'person' | 'company'
  displayName: string
  firstName: string | null
  lastName: string | null
  companyName: string | null
  companyId: string | null
  jobTitle: string | null
  email: string | null
  phone: string | null
  address: string | null
  notes: string | null
  isVendor?: boolean
}

const props = defineProps<{
  contact?: ContactRecord | null
  defaultType?: 'person' | 'company'
  /** A name typed in a picker, to start a new contact with. */
  defaultName?: string
  /** Start a new contact ticked as a vendor. */
  defaultVendor?: boolean
}>()
const emit = defineEmits<{ saved: [contact: ContactRecord], cancel: [] }>()

const typed = props.contact ? '' : (props.defaultName ?? '').trim()
const startType = props.contact?.type ?? props.defaultType ?? 'person'
const split = splitPersonName(typed)
const form = reactive({
  type: startType,
  firstName: props.contact?.firstName ?? (startType === 'person' ? split.firstName : ''),
  lastName: props.contact?.lastName ?? (startType === 'person' ? split.lastName : ''),
  companyName: props.contact?.companyName ?? (startType === 'company' ? typed : ''),
  companyId: props.contact?.companyId ?? undefined as string | undefined,
  jobTitle: props.contact?.jobTitle ?? '',
  email: props.contact?.email ?? '',
  phone: props.contact?.phone ?? '',
  address: props.contact?.address ?? '',
  notes: props.contact?.notes ?? '',
  isVendor: props.contact?.isVendor ?? props.defaultVendor ?? false
})
// A typed name follows a switch between person and company, until either is edited by hand.
watch(() => form.type, (type) => {
  if (!typed) return
  if (type === 'company' && !form.companyName && form.firstName === split.firstName && form.lastName === split.lastName) {
    Object.assign(form, { companyName: typed, firstName: '', lastName: '' })
  }
  else if (type === 'person' && !form.firstName && !form.lastName && form.companyName === typed) {
    Object.assign(form, { ...split, companyName: '' })
  }
})

const { data: companies } = await useFetch('/api/contacts', {
  query: { type: 'company', limit: 5000 },
  transform: r => r.rows.filter(c => c.id !== props.contact?.id).map(c => ({ id: c.id, displayName: c.displayName }))
})

const busy = ref(false)
const error = ref('')

async function save() {
  busy.value = true
  error.value = ''
  const body = { ...form, companyId: form.type === 'person' ? form.companyId ?? null : null }
  try {
    const saved = props.contact
      ? await $fetch<ContactRecord>(`/api/contacts/${props.contact.id}`, { method: 'PATCH', body: { contact: body } })
      : await $fetch<ContactRecord>('/api/contacts', { method: 'POST', body })
    emit('saved', saved)
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save the contact'
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <form class="space-y-4" @submit.prevent="save">
    <UTabs
      v-model="form.type"
      :items="[{ label: 'Person', value: 'person', icon: 'i-lucide-user' }, { label: 'Company', value: 'company', icon: 'i-lucide-building-2' }]"
      :content="false"
      size="sm"
      class="w-full"
    />

    <template v-if="form.type === 'person'">
      <div class="grid grid-cols-2 gap-3">
        <UFormField label="First name">
          <UInput v-model="form.firstName" class="w-full" autofocus />
        </UFormField>
        <UFormField label="Last name">
          <UInput v-model="form.lastName" class="w-full" />
        </UFormField>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <UFormField label="Company">
          <PickOrAdd
            v-model="form.companyId"
            kind="company"
            :items="companies ?? []"
            label-key="displayName"
            placeholder="None"
            clear
            class="w-full"
          />
        </UFormField>
        <UFormField label="Job title">
          <UInput v-model="form.jobTitle" class="w-full" />
        </UFormField>
      </div>
    </template>
    <UFormField v-else label="Company name">
      <UInput v-model="form.companyName" class="w-full" autofocus />
    </UFormField>

    <div class="grid grid-cols-2 gap-3">
      <UFormField label="Email">
        <UInput v-model="form.email" type="email" class="w-full" />
      </UFormField>
      <UFormField label="Phone">
        <UInput v-model="form.phone" type="tel" class="w-full" />
      </UFormField>
    </div>
    <UFormField label="Address">
      <UTextarea v-model="form.address" :rows="2" autoresize class="w-full" />
    </UFormField>
    <UFormField label="Notes">
      <UTextarea v-model="form.notes" :rows="2" autoresize class="w-full" />
    </UFormField>

    <UCheckbox v-model="form.isVendor" label="Vendor" description="Someone the firm buys from. Vendors are listed first when you add an expense." />

    <UAlert v-if="error" color="error" variant="subtle" :title="error" />

    <div class="flex justify-end gap-2">
      <UButton color="neutral" variant="ghost" label="Cancel" @click="emit('cancel')" />
      <UButton type="submit" :label="contact ? 'Save changes' : 'Add contact'" :loading="busy" />
    </div>
  </form>
</template>
