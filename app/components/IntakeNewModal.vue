<script setup lang="ts">
import { INTAKE_SOURCES } from '#shared/intake'

/**
 * Starts a prospect: a new person or company, or someone already in the
 * contacts. Name and how to reach them are enough; the rest is filled in on
 * the prospect's page.
 */
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ saved: [intake: { id: string }] }>()

interface ContactOption { id: string, displayName: string }
const contacts = ref<ContactOption[]>([])
const existing = ref(false)
const contactId = ref<string | undefined>()
const form = reactive({
  type: 'company' as 'person' | 'company',
  firstName: '',
  lastName: '',
  companyName: '',
  email: '',
  phone: '',
  person: { firstName: '', lastName: '', email: '', phone: '', jobTitle: '' },
  title: '',
  source: undefined as string | undefined,
  referredBy: '',
  description: ''
})
const busy = ref(false)
const error = ref('')

watch(open, async (on) => {
  if (!on) return
  error.value = ''
  existing.value = false
  contactId.value = undefined
  Object.assign(form, {
    type: 'company', firstName: '', lastName: '', companyName: '', email: '', phone: '',
    person: { firstName: '', lastName: '', email: '', phone: '', jobTitle: '' },
    title: '', source: undefined, referredBy: '', description: ''
  })
  if (!contacts.value.length) {
    const res = await $fetch<{ rows: ContactOption[] }>('/api/contacts', { query: { limit: 5000 } }).catch(() => ({ rows: [] }))
    contacts.value = res.rows.map(r => ({ id: r.id, displayName: r.displayName }))
  }
}, { immediate: true })

const TYPES = [{ label: 'Company', value: 'company' }, { label: 'Person', value: 'person' }]

async function save() {
  busy.value = true
  error.value = ''
  try {
    const body = existing.value
      ? { contactId: contactId.value, title: form.title, source: form.source, referredBy: form.referredBy, description: form.description }
      : { ...form, person: form.type === 'company' ? form.person : null }
    const intake = await $fetch<{ id: string }>('/api/intakes', { method: 'POST', body })
    open.value = false
    emit('saved', intake)
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save the prospect'
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <UModal v-model:open="open" title="New prospect" description="Someone who may hire you. They are added to your contacts now, so later conflict checks find them whether or not they hire you." :ui="{ content: 'sm:max-w-2xl' }">
    <template #body>
      <form id="intake-new" class="space-y-4" @submit.prevent="save">
        <USwitch v-model="existing" label="Already in your contacts" description="A past client or a company you have on file." />

        <UFormField v-if="existing" label="Contact" required>
          <USelectMenu v-model="contactId" :items="contacts" value-key="id" label-key="displayName" placeholder="Search your contacts" icon="i-lucide-search" virtualize class="w-full" />
        </UFormField>

        <template v-else>
          <URadioGroup v-model="form.type" :items="TYPES" orientation="horizontal" />
          <UFormField v-if="form.type === 'company'" label="Company name" required>
            <UInput v-model="form.companyName" placeholder="e.g. Northwind Coffee Roasters LLC" class="w-full" autofocus />
          </UFormField>
          <div v-else class="grid sm:grid-cols-2 gap-3">
            <UFormField label="First name">
              <UInput v-model="form.firstName" class="w-full" autofocus />
            </UFormField>
            <UFormField label="Last name">
              <UInput v-model="form.lastName" class="w-full" />
            </UFormField>
          </div>

          <div v-if="form.type === 'company'" class="rounded-lg border border-default p-3 space-y-3">
            <div class="text-sm font-medium">
              Person you are dealing with <span class="text-muted font-normal">(signs the engagement letter)</span>
            </div>
            <div class="grid sm:grid-cols-3 gap-3">
              <UFormField label="First name">
                <UInput v-model="form.person.firstName" class="w-full" />
              </UFormField>
              <UFormField label="Last name">
                <UInput v-model="form.person.lastName" class="w-full" />
              </UFormField>
              <UFormField label="Title">
                <UInput v-model="form.person.jobTitle" placeholder="e.g. Managing Member" class="w-full" />
              </UFormField>
              <UFormField label="Email">
                <UInput v-model="form.person.email" type="email" class="w-full" />
              </UFormField>
              <UFormField label="Phone">
                <UInput v-model="form.person.phone" class="w-full" />
              </UFormField>
            </div>
          </div>
          <div v-else class="grid sm:grid-cols-2 gap-3">
            <UFormField label="Email">
              <UInput v-model="form.email" type="email" class="w-full" />
            </UFormField>
            <UFormField label="Phone">
              <UInput v-model="form.phone" class="w-full" />
            </UFormField>
          </div>
        </template>

        <UFormField label="What they need" required hint="Becomes the matter title">
          <UInput v-model="form.title" placeholder="e.g. EMBER & OAK trademark application" class="w-full" />
        </UFormField>
        <div class="grid sm:grid-cols-2 gap-3">
          <UFormField label="How they found you">
            <USelect v-model="form.source" :items="(INTAKE_SOURCES as readonly string[] as string[])" placeholder="Choose" class="w-full" />
          </UFormField>
          <UFormField label="Referred by" hint="Optional">
            <UInput v-model="form.referredBy" class="w-full" />
          </UFormField>
        </div>
        <UFormField label="Notes" hint="Optional">
          <UTextarea v-model="form.description" :rows="3" placeholder="What they told you so far" class="w-full" autoresize />
        </UFormField>
        <UAlert v-if="error" color="error" variant="subtle" :title="error" icon="i-lucide-circle-alert" />
      </form>
    </template>
    <template #footer>
      <div class="flex justify-end gap-2 w-full">
        <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
        <UButton type="submit" form="intake-new" label="Add prospect" :loading="busy" :disabled="existing ? !contactId || !form.title.trim() : !form.title.trim()" />
      </div>
    </template>
  </UModal>
</template>
