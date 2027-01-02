<script setup lang="ts">
import { MATTER_ROLES, formatCents, parseDollars } from '#shared/practice'
import type { MatterForm } from '~/components/MatterFields.vue'

definePageMeta({ area: 'practice' })

type Role = typeof MATTER_ROLES[number]
interface ContactOption { id: string, displayName: string }

const route = useRoute()
const toast = useToast()

const [{ data: options }, { data: contactData }] = await Promise.all([
  useFetch('/api/practice/options'),
  useFetch<{ rows: ContactOption[] }>('/api/contacts', { query: { limit: 5000 } })
])
const contacts = ref<ContactOption[]>((contactData.value?.rows ?? []).map(c => ({ id: c.id, displayName: c.displayName })))
const nameOf = (id: string) => contacts.value.find(c => c.id === id)?.displayName ?? ''

const clientId = ref<string | undefined>(typeof route.query.client === 'string' ? route.query.client : undefined)
const form = ref<MatterForm>({
  title: '',
  statusId: options.value?.statuses.find(s => !s.isClosed)?.id ?? '',
  practiceArea: undefined,
  description: '',
  clientReference: '',
  billingMode: 'hourly',
  hourlyRate: '',
  flatFee: '',
  openedOn: new Date().toLocaleDateString('en-CA'),
  tagIds: []
})
// Starting from a package fills in the details and billing; everything stays editable.
const templateId = ref<string | undefined>()
const templateItems = computed(() => (options.value?.templates ?? []).map(t => ({
  label: t.name,
  value: t.id,
  description: [t.flatFeeCents != null ? `${formatCents(t.flatFeeCents)} flat` : null, t.hourlyRateCents != null ? `${formatCents(t.hourlyRateCents)} per hour` : null].filter(Boolean).join(' · ') || undefined
})))
watch(templateId, (id) => {
  const t = options.value?.templates.find(x => x.id === id)
  if (!t) return
  form.value = {
    ...form.value,
    title: form.value.title.trim() ? form.value.title : (t.titleHint ?? ''),
    practiceArea: t.practiceArea ?? form.value.practiceArea,
    description: t.description ?? form.value.description,
    billingMode: t.billingMode,
    hourlyRate: t.hourlyRateCents == null ? '' : (t.hourlyRateCents / 100).toFixed(2),
    flatFee: t.flatFeeCents == null ? '' : (t.flatFeeCents / 100).toFixed(2),
    tagIds: [...new Set([...form.value.tagIds, ...t.tagIds])]
  }
})

const parties = ref<{ contactId: string | undefined, role: Role }[]>([])

// Adding a contact without leaving the flow. `target` says where the new contact goes.
const adding = ref<{ target: 'client' | number, type: 'person' | 'company' } | null>(null)
const addingOpen = computed({ get: () => !!adding.value, set: (v) => { if (!v) adding.value = null } })
/** A contact added from a picker or the New contact button joins the list (and the conflict search). */
function remember(id: string, displayName: string) {
  if (contacts.value.some(c => c.id === id)) return
  contacts.value = [...contacts.value, { id, displayName }].sort((a, b) => a.displayName.localeCompare(b.displayName))
}
function onContactSaved(c: ContactOption) {
  remember(c.id, c.displayName)
  const target = adding.value?.target
  if (target === 'client') clientId.value = c.id
  else if (typeof target === 'number' && parties.value[target]) parties.value[target].contactId = c.id
  adding.value = null
}

// Conflict check. Names of everyone on the matter are searched automatically;
// extra names cover people who are not contacts yet, such as an adverse mark owner.
const extraTerms = ref<string[]>([])
const selectedIds = computed(() => [clientId.value, ...parties.value.map(p => p.contactId)].filter((v): v is string => !!v))
const terms = computed(() => [...new Set([...selectedIds.value.map(nameOf), ...extraTerms.value].map(t => t.trim()).filter(Boolean))])

const check = ref<{ key: string, results: any[], matchCount: number } | null>(null)
const checking = ref(false)
const reviewed = ref(false)
const conflictNotes = ref('')
const termsKey = computed(() => JSON.stringify([terms.value, selectedIds.value]))
const checkCurrent = computed(() => check.value?.key === termsKey.value)
watch(termsKey, () => { reviewed.value = false })

async function runCheck() {
  checking.value = true
  try {
    const key = termsKey.value
    const res = await $fetch('/api/conflicts/search', { method: 'POST', body: { terms: terms.value, selfContactIds: selectedIds.value } })
    check.value = { key, ...res }
    reviewed.value = false
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'The conflict check could not run', color: 'error' })
  }
  finally {
    checking.value = false
  }
}

const problem = computed(() => {
  if (!clientId.value) return 'Choose a client.'
  if (!form.value.title.trim()) return 'Enter a title.'
  if (parties.value.some(p => !p.contactId)) return 'Choose a contact for each other party, or remove the empty row.'
  if (!checkCurrent.value) return 'Run the conflict check.'
  if (!reviewed.value) return 'Confirm you reviewed the conflict check.'
  return ''
})

const saving = ref(false)
const error = ref('')
async function save() {
  saving.value = true
  error.value = ''
  try {
    const matter = await $fetch<{ id: string, number: string }>('/api/matters', {
      method: 'POST',
      body: {
        title: form.value.title,
        clientId: clientId.value,
        templateId: templateId.value ?? null,
        statusId: form.value.statusId,
        practiceArea: form.value.practiceArea ?? null,
        description: form.value.description,
        clientReference: form.value.clientReference,
        billingMode: form.value.billingMode,
        hourlyRateCents: parseDollars(form.value.hourlyRate),
        flatFeeCents: parseDollars(form.value.flatFee),
        openedOn: form.value.openedOn,
        tagIds: form.value.tagIds,
        parties: parties.value,
        conflict: { terms: terms.value, notes: conflictNotes.value }
      }
    })
    toast.add({ title: `Matter ${matter.number} opened`, color: 'success' })
    await navigateTo(`/matters/${matter.id}`)
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not open the matter'
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="New matter">
        <template #leading>
          <UButton icon="i-lucide-arrow-left" color="neutral" variant="ghost" to="/matters" aria-label="Back to matters" />
        </template>
      </AppNavbar>
    </template>

    <template #body>
      <form class="max-w-3xl space-y-6" @submit.prevent="save">
        <UCard>
          <template #header>
            <h2 class="font-semibold">
              1. Client
            </h2>
          </template>
          <div class="flex flex-wrap gap-2">
            <PickOrAdd
              v-model="clientId"
              kind="client"
              :items="contacts"
              label-key="displayName"
              virtualize
              @created="c => remember(c.id, c.label)"
              placeholder="Search your contacts"
              icon="i-lucide-search"
              class="w-full sm:w-auto sm:flex-1"
            />
            <UButton color="neutral" variant="outline" icon="i-lucide-plus" label="New contact" @click="adding = { target: 'client', type: 'company' }" />
          </div>
        </UCard>

        <UCard>
          <template #header>
            <h2 class="font-semibold">
              2. Matter details and billing
            </h2>
          </template>
          <UFormField v-if="templateItems.length" label="Start from a package" hint="Optional" class="mb-4 pb-4 border-b border-default">
            <USelectMenu v-model="templateId" :items="templateItems" value-key="value" placeholder="Choose a standard package" icon="i-lucide-package" clear class="w-full" />
          </UFormField>
          <MatterFields v-model="form" :client-id="clientId" :statuses="options?.statuses ?? []" :tags="options?.tags ?? []" />
        </UCard>

        <UCard>
          <template #header>
            <div>
              <h2 class="font-semibold">
                3. Other parties
              </h2>
              <p class="text-sm text-muted">
                Anyone else involved: additional client contacts, the other side and their counsel.
              </p>
            </div>
          </template>
          <div class="space-y-2">
            <div v-for="(p, i) in parties" :key="i" class="flex flex-wrap gap-2">
              <PickOrAdd
                v-model="p.contactId"
                kind="contact"
                :items="contacts.filter(c => c.id !== clientId)"
                label-key="displayName"
                virtualize
                @created="c => remember(c.id, c.label)"
                placeholder="Search your contacts"
                class="w-full sm:w-auto sm:flex-1"
              />
              <USelect v-model="p.role" :items="[...MATTER_ROLES]" class="flex-1 sm:flex-none sm:w-48" />
              <UButton color="neutral" variant="ghost" icon="i-lucide-plus" aria-label="Add a new contact for this row" @click="adding = { target: i, type: 'person' }" />
              <UButton color="neutral" variant="ghost" icon="i-lucide-x" aria-label="Remove this party" @click="parties.splice(i, 1)" />
            </div>
            <UButton color="neutral" variant="outline" icon="i-lucide-plus" label="Add a party" @click="parties.push({ contactId: undefined, role: 'Opposing party' })" />
          </div>
        </UCard>

        <UCard>
          <template #header>
            <div>
              <h2 class="font-semibold">
                4. Conflict check
              </h2>
              <p class="text-sm text-muted">
                Searches every contact and matter for the names below. The search and your review are saved with the matter.
              </p>
            </div>
          </template>
          <div class="space-y-4">
            <div>
              <div class="text-sm font-medium mb-1.5">
                Names to search
              </div>
              <div v-if="selectedIds.length" class="flex flex-wrap gap-1.5 mb-2">
                <UBadge v-for="id in selectedIds" :key="id" color="neutral" variant="subtle" :label="nameOf(id)" />
              </div>
              <UInputTags v-model="extraTerms" placeholder="Add other names, then press Enter" class="w-full" />
              <p class="text-xs text-muted mt-1">
                Add anyone not in your contacts yet, such as an adverse mark owner, a parent company or a former name.
              </p>
            </div>

            <UButton
              color="neutral"
              variant="outline"
              icon="i-lucide-scan-search"
              :label="check && !checkCurrent ? 'Run again, the names changed' : check ? 'Run again' : 'Run conflict check'"
              :loading="checking"
              :disabled="!terms.length"
              @click="runCheck"
            />

            <template v-if="check && checkCurrent">
              <ConflictResults :results="check.results" />
              <UFormField label="Notes" :hint="check.matchCount ? 'Say why any match is not a conflict' : 'Optional'">
                <UTextarea v-model="conflictNotes" :rows="2" autoresize class="w-full" />
              </UFormField>
              <UCheckbox
                v-model="reviewed"
                :label="check.matchCount ? 'I reviewed these matches and there is no conflict that prevents this matter' : 'I reviewed the search and found no conflict'"
              />
            </template>
          </div>
        </UCard>

        <UAlert v-if="error" color="error" variant="subtle" :title="error" />

        <div class="flex items-center justify-end gap-3">
          <span v-if="problem" class="text-sm text-muted">{{ problem }}</span>
          <UButton color="neutral" variant="ghost" label="Cancel" to="/matters" />
          <UButton type="submit" label="Open matter" :disabled="!!problem" :loading="saving" />
        </div>
      </form>

      <UModal v-model:open="addingOpen" title="New contact" description="They are added to your contacts and to this matter.">
        <template #body>
          <ContactForm v-if="adding" :default-type="adding.type" @saved="onContactSaved" @cancel="adding = null" />
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
