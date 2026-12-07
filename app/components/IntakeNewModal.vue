<script setup lang="ts">
import { INTAKE_PARTY_ROLES, INTAKE_SOURCES } from '#shared/intake'
import type { IntakePrefill } from '#shared/intakeSources'

/**
 * Starts a prospect: a new person or company, or someone already in the
 * contacts. The details can be typed in, or read by Claude from an email, a
 * response to the intake form, or pasted text; either way the user checks the
 * form before anything is saved.
 */
const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ formResponseId?: string | null }>()
const emit = defineEmits<{ saved: [intake: { id: string }] }>()

interface ContactOption { id: string, displayName: string }
interface InboxMessage { id: string, from: string, fromEmail: string, subject: string, date: string, snippet: string, intakeId: string | null }

const contacts = ref<ContactOption[]>([])
const existing = ref(false)
const contactId = ref<string | undefined>()
const blankPerson = () => ({ firstName: '', lastName: '', email: '', phone: '', jobTitle: '' })
const blank = () => ({
  type: 'company' as 'person' | 'company',
  firstName: '',
  lastName: '',
  companyName: '',
  email: '',
  phone: '',
  person: blankPerson(),
  title: '',
  source: undefined as string | undefined,
  referredBy: '',
  description: '',
  marks: '',
  goodsServices: '',
  deadline: '',
  otherParties: [] as { name: string, role: string }[]
})
const form = reactive(blank())
const more = ref(false)
const busy = ref(false)
const error = ref('')

// Where the details came from.
const mode = ref<'type' | 'email' | 'paste'>('type')
const MODES = [
  { label: 'Type it in', value: 'type', icon: 'i-lucide-keyboard' },
  { label: 'From an email', value: 'email', icon: 'i-lucide-mail' },
  { label: 'Paste text', value: 'paste', icon: 'i-lucide-clipboard-paste' }
]
const source = reactive({ gmailMessageId: null as string | null, formResponseId: null as string | null, label: '', notInquiry: false })
const reading = ref(false)

const search = ref('')
const inbox = ref<InboxMessage[]>([])
const inboxBusy = ref(false)
const inboxError = ref('')
const pasted = ref('')

watch(open, async (on) => {
  if (!on) return
  error.value = ''
  existing.value = false
  contactId.value = undefined
  more.value = false
  mode.value = 'type'
  pasted.value = ''
  Object.assign(form, blank())
  Object.assign(source, { gmailMessageId: null, formResponseId: null, label: '', notInquiry: false })
  if (!contacts.value.length) {
    const res = await $fetch<{ rows: ContactOption[] }>('/api/contacts', { query: { limit: 5000 } }).catch(() => ({ rows: [] }))
    contacts.value = res.rows.map(r => ({ id: r.id, displayName: r.displayName }))
  }
  if (props.formResponseId) await read({ formResponseId: props.formResponseId })
}, { immediate: true })

watch(mode, (m) => {
  if (m === 'email' && !inbox.value.length && !inboxBusy.value) loadInbox()
})

async function loadInbox() {
  inboxBusy.value = true
  inboxError.value = ''
  try {
    inbox.value = (await $fetch<{ messages: InboxMessage[] }>('/api/intake-sources/inbox', { query: { q: search.value } })).messages
  }
  catch (e: any) {
    inboxError.value = e?.data?.statusMessage || 'Gmail could not be read'
  }
  finally {
    inboxBusy.value = false
  }
}

function fill(p: IntakePrefill) {
  Object.assign(form, blank(), {
    type: p.type, firstName: p.firstName, lastName: p.lastName, companyName: p.companyName,
    email: p.email, phone: p.phone, person: { ...p.person }, title: p.title, source: p.source,
    referredBy: p.referredBy, description: p.description, marks: p.marks, goodsServices: p.goodsServices,
    deadline: p.deadline, otherParties: p.otherParties.map(x => ({ ...x }))
  })
  existing.value = !!p.contactId
  contactId.value = p.contactId ?? undefined
  if (p.contactId && !contacts.value.some(c => c.id === p.contactId)) contacts.value.push({ id: p.contactId, displayName: p.contactName ?? '' })
  more.value = !!(p.marks || p.goodsServices || p.deadline || p.otherParties.length)
}

async function read(body: { gmailMessageId?: string, formResponseId?: string, text?: string }) {
  reading.value = true
  error.value = ''
  try {
    const res = await $fetch<{ prefill: IntakePrefill, label: string, notAnInquiry: boolean, gmailMessageId: string | null, formResponseId: string | null }>('/api/intake-sources/extract', { method: 'POST', body })
    fill(res.prefill)
    Object.assign(source, { gmailMessageId: res.gmailMessageId, formResponseId: res.formResponseId, label: res.label, notInquiry: res.notAnInquiry })
    mode.value = 'type'
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Claude could not read that'
  }
  finally {
    reading.value = false
  }
}

const TYPES = [{ label: 'Company', value: 'company' }, { label: 'Person', value: 'person' }]
const roles = INTAKE_PARTY_ROLES as readonly string[] as string[]
const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

async function save() {
  busy.value = true
  error.value = ''
  try {
    const extra = {
      title: form.title, source: form.source, referredBy: form.referredBy, description: form.description,
      marks: form.marks, goodsServices: form.goodsServices, deadline: form.deadline,
      otherParties: form.otherParties.filter(p => p.name.trim()),
      gmailMessageId: source.gmailMessageId, formResponseId: source.formResponseId
    }
    const body = existing.value
      ? { contactId: contactId.value, ...extra }
      : { ...form, ...extra, person: form.type === 'company' ? form.person : null }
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
      <div class="space-y-4">
        <UTabs v-if="!props.formResponseId" v-model="mode" :items="MODES" :content="false" size="sm" class="w-full" />

        <div v-if="reading" class="py-10 flex flex-col items-center gap-2 text-muted text-sm">
          <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin" />
          Claude is reading it and filling in the form…
        </div>

        <!-- Choose an email -->
        <div v-else-if="mode === 'email'" class="space-y-3">
          <form class="flex gap-2" @submit.prevent="loadInbox">
            <UInput v-model="search" icon="i-lucide-search" placeholder="Search Gmail, e.g. a name or from:someone@example.com" class="flex-1" />
            <UButton type="submit" color="neutral" variant="outline" label="Search" :loading="inboxBusy" />
          </form>
          <UAlert v-if="inboxError" color="error" variant="subtle" :title="inboxError" icon="i-lucide-circle-alert" />
          <p v-else class="text-xs text-muted">
            Your inbox from the last 30 days. Pick the email the prospect (or the person referring them) sent, and Claude fills in the form for you to check.
          </p>
          <div class="max-h-96 overflow-y-auto divide-y divide-default rounded-lg border border-default">
            <button
              v-for="m in inbox"
              :key="m.id"
              type="button"
              class="w-full text-left p-3 hover:bg-elevated/60 disabled:opacity-50"
              :disabled="!!m.intakeId"
              @click="read({ gmailMessageId: m.id })"
            >
              <div class="flex items-baseline justify-between gap-3">
                <span class="font-medium text-sm truncate">{{ m.from }}</span>
                <span class="text-xs text-muted shrink-0">{{ when(m.date) }}</span>
              </div>
              <div class="text-sm truncate">
                {{ m.subject || '(no subject)' }}
              </div>
              <div class="text-xs text-muted line-clamp-2">
                {{ m.snippet }}
              </div>
              <UBadge v-if="m.intakeId" class="mt-1" size="sm" color="neutral" variant="subtle" label="Already a prospect" />
            </button>
            <p v-if="!inbox.length && !inboxBusy" class="p-4 text-sm text-muted">
              No messages found.
            </p>
          </div>
        </div>

        <!-- Paste text -->
        <div v-else-if="mode === 'paste'" class="space-y-3">
          <UTextarea v-model="pasted" :rows="10" class="w-full" placeholder="Paste an email, a LinkedIn message, or your notes from a call" />
          <div class="flex justify-end">
            <UButton icon="i-lucide-sparkles" label="Read it" :disabled="pasted.trim().length < 20" @click="read({ text: pasted })" />
          </div>
        </div>

        <!-- The form itself -->
        <form v-else id="intake-new" class="space-y-4" @submit.prevent="save">
          <UAlert
            v-if="source.label"
            :color="source.notInquiry ? 'warning' : 'info'"
            variant="subtle"
            icon="i-lucide-sparkles"
            :title="source.notInquiry ? `This ${source.label} may not be a new inquiry` : `Filled in from the ${source.label}`"
            description="Check every field before adding. Nothing is saved until you press Add prospect."
          />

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

          <UButton v-if="!more" color="neutral" variant="link" size="sm" icon="i-lucide-plus" label="Marks, goods and services, deadline, other people" class="px-0" @click="more = true" />
          <div v-else class="space-y-3 rounded-lg border border-default p-3">
            <div class="grid sm:grid-cols-2 gap-3">
              <UFormField label="Marks" hint="One per line">
                <UTextarea v-model="form.marks" :rows="2" autoresize class="w-full" />
              </UFormField>
              <UFormField label="Goods and services">
                <UTextarea v-model="form.goodsServices" :rows="2" autoresize class="w-full" />
              </UFormField>
            </div>
            <UFormField label="Deadline">
              <UInput v-model="form.deadline" placeholder="e.g. launch in March 2027" class="w-full" />
            </UFormField>
            <div>
              <div class="text-sm font-medium mb-1">
                Other people involved <span class="text-muted font-normal">(searched in the conflict check)</span>
              </div>
              <div class="space-y-2">
                <div v-for="(p, n) in form.otherParties" :key="n" class="flex gap-2">
                  <UInput v-model="p.name" placeholder="Name" class="flex-1" />
                  <USelect v-model="p.role" :items="roles" class="w-56" />
                  <UButton color="neutral" variant="ghost" icon="i-lucide-x" aria-label="Remove" @click="form.otherParties.splice(n, 1)" />
                </div>
                <UButton color="neutral" variant="outline" size="sm" icon="i-lucide-plus" label="Add a name" @click="form.otherParties.push({ name: '', role: 'Opposing party' })" />
              </div>
            </div>
          </div>
        </form>

        <UAlert v-if="error" color="error" variant="subtle" :title="error" icon="i-lucide-circle-alert" />
      </div>
    </template>
    <template #footer>
      <div class="flex justify-end gap-2 w-full">
        <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
        <UButton
          v-if="mode === 'type' && !reading"
          type="submit"
          form="intake-new"
          label="Add prospect"
          :loading="busy"
          :disabled="existing ? !contactId || !form.title.trim() : !form.title.trim()"
        />
      </div>
    </template>
  </UModal>
</template>
