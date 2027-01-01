<script setup lang="ts">
import { parseDollars } from '#shared/practice'
import { quickMatterPrefill } from '#shared/pickers'

/**
 * Opens a matter without leaving the window you are in: client, title,
 * billing and the conflict check the full form requires. The rest (tags,
 * parties, description) can be filled in on the matter page later.
 */
export interface QuickMatter { id: string, number: string, title: string, clientId: string, clientName: string }
const props = defineProps<{
  /** What was typed in the matter picker. */
  text?: string
  /** A client to start with, such as the client already chosen nearby. */
  clientId?: string
}>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ saved: [matter: QuickMatter] }>()
const toast = useToast()

interface ContactOption { id: string, displayName: string }
const contacts = ref<ContactOption[]>([])
const statuses = ref<{ id: string, name: string, isClosed: boolean }[]>([])
const clientId = ref<string | undefined>()
const form = reactive({ title: '', billingMode: 'hourly' as 'hourly' | 'flat_fee' | 'mixed', hourlyRate: '', flatFee: '' })
const extraTerms = ref<string[]>([])
const check = ref<{ key: string, results: any[], matchCount: number } | null>(null)
const checking = ref(false)
const reviewed = ref(false)
const notes = ref('')
const busy = ref(false)
const loading = ref(false)
const error = ref('')

const BILLING = [{ label: 'Hourly', value: 'hourly' }, { label: 'Flat fee', value: 'flat_fee' }, { label: 'Flat fee plus hourly', value: 'mixed' }]

watch(open, async (on) => {
  if (!on) return
  error.value = ''
  check.value = null
  reviewed.value = false
  notes.value = ''
  extraTerms.value = []
  Object.assign(form, { title: '', billingMode: 'hourly', hourlyRate: '', flatFee: '' })
  loading.value = true
  try {
    const [c, o] = await Promise.all([
      $fetch<{ rows: ContactOption[] }>('/api/contacts', { query: { limit: 5000 } }),
      $fetch<{ statuses: { id: string, name: string, isClosed: boolean }[] }>('/api/practice/options')
    ])
    contacts.value = c.rows.map(r => ({ id: r.id, displayName: r.displayName })).sort((a, b) => a.displayName.localeCompare(b.displayName))
    statuses.value = o.statuses
  }
  catch {
    error.value = 'Could not load your contacts'
  }
  finally {
    loading.value = false
  }
  const pre = quickMatterPrefill(props.text ?? '', contacts.value)
  clientId.value = pre.clientId ?? props.clientId
  form.title = pre.title
}, { immediate: true })

const { help: rateHelp, placeholder: ratePlaceholder } = useFollowedRate(clientId)
const nameOf = (id: string | undefined) => contacts.value.find(c => c.id === id)?.displayName ?? ''
function onClientAdded(c: { id: string, label: string }) {
  if (!contacts.value.some(x => x.id === c.id)) contacts.value = [...contacts.value, { id: c.id, displayName: c.label }]
}

const terms = computed(() => [...new Set([nameOf(clientId.value), ...extraTerms.value].map(t => t.trim()).filter(Boolean))])
const termsKey = computed(() => JSON.stringify([terms.value, clientId.value]))
const checkCurrent = computed(() => check.value?.key === termsKey.value)
watch(termsKey, () => { reviewed.value = false })

async function runCheck() {
  checking.value = true
  try {
    const key = termsKey.value
    const res = await $fetch<{ results: any[], matchCount: number }>('/api/conflicts/search', { method: 'POST', body: { terms: terms.value, selfContactIds: clientId.value ? [clientId.value] : [] } })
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
  if (!form.title.trim()) return 'Enter a title.'
  if (!checkCurrent.value) return 'Run the conflict check.'
  if (!reviewed.value) return 'Confirm you reviewed it.'
  return ''
})

async function save() {
  if (problem.value) return
  busy.value = true
  error.value = ''
  try {
    const m = await $fetch<{ id: string, number: string, title: string, clientId: string }>('/api/matters', {
      method: 'POST',
      body: {
        title: form.title,
        clientId: clientId.value,
        statusId: statuses.value.find(s => !s.isClosed)?.id ?? statuses.value[0]?.id,
        billingMode: form.billingMode,
        hourlyRateCents: form.billingMode === 'flat_fee' ? null : parseDollars(form.hourlyRate),
        flatFeeCents: form.billingMode === 'hourly' ? null : parseDollars(form.flatFee),
        openedOn: today(),
        conflict: { terms: terms.value, notes: notes.value }
      }
    })
    toast.add({ title: `Matter ${m.number} opened`, color: 'success' })
    emit('saved', { id: m.id, number: m.number, title: m.title, clientId: m.clientId, clientName: nameOf(m.clientId) })
    open.value = false
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not open the matter'
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <UModal v-model:open="open" title="New matter" description="Opened now, with a conflict check. Add parties, tags and notes on the matter page later." :ui="{ content: 'sm:max-w-xl' }">
    <template #body>
      <form class="space-y-4" @submit.prevent="save">
        <UFormField label="Client" required>
          <PickOrAdd
            v-model="clientId"
            kind="client"
            :items="contacts"
            label-key="displayName"
            :placeholder="loading ? 'Loading…' : 'Search your contacts'"
            icon="i-lucide-search"
            virtualize
            class="w-full"
            @created="onClientAdded"
          />
        </UFormField>
        <UFormField label="Title" required>
          <UInput v-model="form.title" placeholder="e.g. HALCYON word mark, Classes 9 and 42" class="w-full" autofocus />
        </UFormField>
        <div class="grid grid-cols-2 gap-3">
          <UFormField label="Billing">
            <USelect v-model="form.billingMode" :items="BILLING" class="w-full" />
          </UFormField>
          <UFormField v-if="form.billingMode !== 'flat_fee'" label="Hourly rate" hint="Optional" :help="rateHelp">
            <UInput v-model="form.hourlyRate" inputmode="decimal" :placeholder="ratePlaceholder" class="w-full">
              <template #leading>
                <span class="text-muted">$</span>
              </template>
            </UInput>
          </UFormField>
          <UFormField v-if="form.billingMode !== 'hourly'" label="Flat fee" hint="Optional">
            <UInput v-model="form.flatFee" inputmode="decimal" placeholder="0.00" class="w-full">
              <template #leading>
                <span class="text-muted">$</span>
              </template>
            </UInput>
          </UFormField>
        </div>

        <div class="rounded-lg border border-default p-3 space-y-3">
          <div class="text-sm font-medium">
            Conflict check
          </div>
          <div v-if="nameOf(clientId)" class="flex flex-wrap gap-1.5">
            <UBadge color="neutral" variant="subtle" :label="nameOf(clientId)" />
          </div>
          <UInputTags v-model="extraTerms" placeholder="Other names to search, then press Enter" size="sm" class="w-full" />
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            icon="i-lucide-scan-search"
            :label="check && !checkCurrent ? 'Run again, the names changed' : check ? 'Run again' : 'Run conflict check'"
            :loading="checking"
            :disabled="!terms.length"
            @click="runCheck"
          />
          <template v-if="check && checkCurrent">
            <ConflictResults :results="check.results" />
            <UFormField label="Notes" :hint="check.matchCount ? 'Say why any match is not a conflict' : 'Optional'">
              <UTextarea v-model="notes" :rows="2" autoresize class="w-full" />
            </UFormField>
            <UCheckbox
              v-model="reviewed"
              :label="check.matchCount ? 'I reviewed these matches and there is no conflict that prevents this matter' : 'I reviewed the search and found no conflict'"
            />
          </template>
        </div>

        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <div class="flex items-center justify-end gap-3">
          <span v-if="problem" class="text-sm text-muted">{{ problem }}</span>
          <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
          <UButton type="submit" label="Open matter" :disabled="!!problem" :loading="busy" />
        </div>
      </form>
    </template>
  </UModal>
</template>
