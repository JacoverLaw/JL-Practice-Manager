<script setup lang="ts">
import { LETTER_FIELDS, LETTER_FIELD_NAMES } from '#shared/intakeLetters'
import { formatCents, parseDollars } from '#shared/practice'

/**
 * The engagement letter and retainer on a prospect's page: make the letter
 * from a template into the prospect's Drive folder, send it with Google
 * eSignature (by hand), spot the signed copy, and take the retainer into
 * trust through Confido.
 */
const props = defineProps<{
  intake: {
    id: string
    stage: string
    billingMode: string | null
    conflictClearedAt: string | Date | null
    letterSentAt: string | Date | null
    letterSignedAt: string | Date | null
    letterDocId: string | null
    retainerCents: number | null
    retainerLinkUrl: string | null
    retainerPaidCents: number
    retainerPaidOn: string | null
    retainerTrustId: string | null
  }
  open: boolean
}>()
const emit = defineEmits<{ changed: [] }>()
const toast = useToast()
const errMsg = (e: any, fallback: string) => e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || fallback

interface LetterState {
  canWrite: boolean
  values: Record<string, string>
  templates: { id: string, name: string }[]
  letter: { id: string, name: string | null, url: string, madeAt: string | null } | null
  folderUrl: string | null
  signed: { id: string, name: string | null, url: string } | null
  found: { id: string, name: string, url: string } | null
  lookError: string | null
}
const { data: state, refresh: refreshLetter } = useLazyFetch<LetterState>(() => `/api/intakes/${props.intake.id}/letter`, { server: false })
async function changed() {
  await refreshLetter()
  emit('changed')
}

const when = (iso: string | Date | null) => iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''
const day = (iso: string | null) => iso ? new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''

// ── Making the letter ──────────────────────────────────────────────────
const making = ref(false)
const templateId = ref<string | undefined>()
const values = reactive<Record<string, string>>({})
const busy = ref(false)
function startLetter() {
  Object.assign(values, state.value?.values ?? {})
  templateId.value = templateId.value && state.value?.templates.some(t => t.id === templateId.value) ? templateId.value : state.value?.templates[0]?.id
  adding.value = !state.value?.templates.length
  making.value = true
}
async function makeLetter() {
  busy.value = true
  const tab = window.open('', '_blank')
  try {
    const r = await $fetch<{ url: string }>(`/api/intakes/${props.intake.id}/letter`, { method: 'POST', body: { templateId: templateId.value, values } })
    making.value = false
    if (tab) tab.location.href = r.url
    toast.add({ title: 'Letter made in the prospect\'s Drive folder', description: 'Check it, then send it with Tools, eSignature, Request signature.', color: 'success' })
    await changed()
  }
  catch (e: any) {
    tab?.close()
    toast.add({ title: errMsg(e, 'The letter could not be made'), color: 'error' })
  }
  finally {
    busy.value = false
  }
}

// ── Templates ──────────────────────────────────────────────────────────
const adding = ref(false)
const newTemplate = reactive({ link: '', fromPastLetter: true, name: '' })
const addingBusy = ref(false)
async function addTemplate() {
  addingBusy.value = true
  try {
    const t = await $fetch<{ id: string, name: string, fields: string[], url: string }>('/api/intake-sources/letter-templates', { method: 'POST', body: newTemplate })
    await refreshLetter()
    templateId.value = t.id
    adding.value = false
    Object.assign(newTemplate, { link: '', fromPastLetter: true, name: '' })
    toast.add({
      title: `Template "${t.name}" added`,
      description: `Fields: ${t.fields.join(', ')}. Open it in Google Docs to check the wording once.`,
      color: 'success',
      actions: [{ label: 'Open template', onClick: () => { window.open(t.url, '_blank') } }]
    })
  }
  catch (e: any) {
    toast.add({ title: errMsg(e, 'The template could not be added'), color: 'error' })
  }
  finally {
    addingBusy.value = false
  }
}
async function removeTemplate(id: string) {
  await $fetch('/api/intake-sources/letter-templates-remove', { method: 'POST', body: { id } })
  await refreshLetter()
  if (templateId.value === id) templateId.value = state.value?.templates[0]?.id
}
const templateItems = computed(() => (state.value?.templates ?? []).map(t => ({ label: t.name, value: t.id })))
const KINDS = [
  { label: 'Make one from a past letter', description: 'A Word file, PDF or Google Doc you sent a client. Claude copies it into a new Google Doc and swaps the client\'s details for fields. The past letter is not changed.', value: true },
  { label: 'A Google Doc that already has fields', description: 'Fields are written in double braces, such as {{Client}} or {{Scope}}.', value: false }
]
const docLink = (id: string) => `https://docs.google.com/document/d/${id}/edit`
const braces = (f: string) => `{{${f}}}`
const big = new Set(['Address', 'Scope', 'Marks', 'Goods and services'])

// ── Signed copy ────────────────────────────────────────────────────────
async function useSigned(f: { id: string, name: string }) {
  try {
    await $fetch(`/api/intakes/${props.intake.id}/signed`, { method: 'POST', body: { fileId: f.id, fileName: f.name } })
    toast.add({ title: 'Marked signed. Ready to open as a client.', color: 'success' })
    await changed()
  }
  catch (e: any) {
    toast.add({ title: errMsg(e, 'Could not save'), color: 'error' })
  }
}
async function mark(body: { letterSent?: boolean, letterSigned?: boolean }) {
  try {
    await $fetch(`/api/intakes/${props.intake.id}`, { method: 'PATCH', body })
    await changed()
  }
  catch (e: any) {
    toast.add({ title: errMsg(e, 'Could not save'), color: 'error' })
  }
}

// ── Retainer ───────────────────────────────────────────────────────────
const needsRetainer = computed(() => props.intake.billingMode !== 'flat_fee')
const retainer = ref(props.intake.retainerCents == null ? '' : (props.intake.retainerCents / 100).toFixed(2))
watch(() => props.intake.retainerCents, (c) => { retainer.value = c == null ? '' : (c / 100).toFixed(2) })
const retainerBusy = ref(false)
async function makeRetainer() {
  const cents = parseDollars(retainer.value)
  if (!cents) return toast.add({ title: 'Enter the retainer amount', color: 'error' })
  retainerBusy.value = true
  try {
    await $fetch(`/api/intakes/${props.intake.id}/retainer`, { method: 'POST', body: { amountCents: cents } })
    toast.add({ title: 'Payment link ready', description: 'Make the letter after this and the link goes into it as {{Retainer link}}.', color: 'success' })
    emit('changed')
  }
  catch (e: any) {
    toast.add({ title: errMsg(e, 'The payment link could not be made'), color: 'error' })
  }
  finally {
    retainerBusy.value = false
  }
}
async function checkRetainer(quiet = false) {
  try {
    const r = await $fetch<{ retainerPaidCents: number }>(`/api/intakes/${props.intake.id}/retainer-check`, { method: 'POST' })
    if (r.retainerPaidCents !== props.intake.retainerPaidCents) emit('changed')
    else if (!quiet) toast.add({ title: 'Not paid yet', color: 'neutral' })
  }
  catch (e: any) {
    if (!quiet) toast.add({ title: errMsg(e, 'Confido could not be reached'), color: 'error' })
  }
}
onMounted(() => {
  if (props.open && props.intake.retainerLinkUrl && !props.intake.retainerPaidCents) checkRetainer(true)
})
async function copyLink() {
  await navigator.clipboard.writeText(props.intake.retainerLinkUrl ?? '')
  toast.add({ title: 'Link copied', color: 'success' })
}
</script>

<template>
  <div class="space-y-4">
    <!-- Retainer -->
    <div v-if="needsRetainer" class="border-t border-default pt-3 space-y-2">
      <div class="flex items-baseline justify-between gap-2">
        <span class="text-sm font-medium">Retainer into trust</span>
        <span v-if="intake.retainerPaidCents" class="text-sm text-success font-medium">
          {{ formatCents(intake.retainerPaidCents) }} paid {{ day(intake.retainerPaidOn) }}
        </span>
      </div>
      <template v-if="!intake.retainerPaidCents && open">
        <div class="flex flex-wrap items-center gap-2">
          <UInput v-model="retainer" inputmode="decimal" placeholder="0.00" class="w-36">
            <template #leading>
              <span class="text-muted">$</span>
            </template>
          </UInput>
          <UButton size="sm" color="neutral" variant="outline" icon="i-lucide-link" :label="intake.retainerLinkUrl ? 'Change amount' : 'Make payment link'" :loading="retainerBusy" @click="makeRetainer" />
        </div>
        <div v-if="intake.retainerLinkUrl" class="flex flex-wrap items-center gap-2 text-sm">
          <ULink :to="intake.retainerLinkUrl" target="_blank" class="text-primary truncate max-w-72">{{ intake.retainerLinkUrl }}</ULink>
          <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-copy" label="Copy" @click="copyLink" />
          <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-refresh-cw" label="Check payment" @click="checkRetainer()" />
        </div>
      </template>
      <p class="text-xs text-muted">
        <template v-if="intake.retainerPaidCents">
          {{ intake.retainerTrustId ? 'Recorded in trust on the matter.' : 'It goes onto the new matter\'s trust ledger when you open the client.' }}
        </template>
        <template v-else>
          Paid through Confido straight into your trust account, with no card fee added. Recorded in trust when you open the client.
        </template>
      </p>
    </div>

    <!-- Letter -->
    <div class="border-t border-default pt-3 space-y-2">
      <div class="flex items-center justify-between gap-2 text-sm">
        <span class="font-medium">Engagement letter</span>
        <template v-if="state?.letter">
          <UButton size="sm" color="neutral" variant="outline" icon="i-lucide-file-text" label="Open in Google Docs" :to="state.letter.url" target="_blank" />
        </template>
        <UButton
          v-else-if="open"
          size="sm"
          color="neutral"
          variant="outline"
          icon="i-lucide-file-plus"
          label="Make letter"
          :disabled="!intake.conflictClearedAt || !state?.canWrite"
          :title="!intake.conflictClearedAt ? 'Clear the conflict check first' : ''"
          @click="startLetter"
        />
      </div>
      <p v-if="state && !state.canWrite" class="text-xs text-muted">
        Making letters needs Google connected with Drive ticked (Settings, Integrations).
      </p>
      <p v-else-if="state?.letter && !intake.letterSignedAt" class="text-xs text-muted">
        Made {{ when(state.letter.madeAt) }} in the prospect's <ULink :to="state.folderUrl ?? undefined" target="_blank" class="text-primary">Drive folder</ULink>.
        Check it, then in Google Docs choose Tools, eSignature, Request signature. The signed copy is spotted here when it lands in that folder.
        <UButton v-if="open" size="xs" color="neutral" variant="link" label="Make it again" class="px-1" @click="startLetter" />
      </p>

      <UAlert
        v-if="state?.found && !intake.letterSignedAt"
        color="success"
        variant="subtle"
        icon="i-lucide-file-check"
        title="Signed copy found in Drive"
        :description="state.found.name"
        :actions="[{ label: 'Mark signed', color: 'success', onClick: () => useSigned(state!.found!) }, { label: 'Open', color: 'neutral', variant: 'ghost', to: state.found.url, target: '_blank' }]"
      />
      <UAlert v-if="state?.lookError" color="warning" variant="subtle" icon="i-lucide-triangle-alert" :title="state.lookError" />

      <div class="flex items-center justify-between gap-2 text-sm">
        <span>Sent for signature</span>
        <span v-if="intake.letterSentAt" class="text-muted">{{ when(intake.letterSentAt) }}</span>
        <UButton v-else-if="open" size="sm" color="neutral" variant="outline" label="Mark sent" :disabled="!intake.conflictClearedAt" @click="mark({ letterSent: true })" />
      </div>
      <div class="flex items-center justify-between gap-2 text-sm">
        <span>Signed by the client</span>
        <span v-if="intake.letterSignedAt" class="text-success font-medium">
          {{ when(intake.letterSignedAt) }}
          <ULink v-if="state?.signed" :to="state.signed.url" target="_blank" class="ml-1 text-primary font-normal">signed copy</ULink>
        </span>
        <UButton v-else-if="open" size="sm" color="neutral" variant="outline" label="Mark signed" :disabled="!intake.conflictClearedAt" @click="mark({ letterSigned: true })" />
      </div>
    </div>

    <UModal v-model:open="making" title="Make the engagement letter" description="A copy of the template is made in the prospect's folder under Prospects in Drive, with these filled in." :ui="{ content: 'sm:max-w-3xl' }">
      <template #body>
        <div class="space-y-4">
          <div class="flex items-end gap-2">
            <UFormField label="Template" class="flex-1">
              <USelect v-model="templateId" :items="templateItems" placeholder="Add a template first" class="w-full" />
            </UFormField>
            <UButton color="neutral" variant="outline" icon="i-lucide-plus" label="Add a template" @click="adding = !adding" />
          </div>

          <div v-if="adding" class="rounded-lg border border-default p-3 space-y-3">
            <URadioGroup v-model="newTemplate.fromPastLetter" :items="KINDS" />
            <UInput v-model="newTemplate.link" placeholder="Paste the Google Drive or Google Docs link" class="w-full" />
            <UInput v-model="newTemplate.name" placeholder="Name, e.g. Engagement letter (entity)" class="w-full" />
            <div class="flex justify-end">
              <UButton :label="newTemplate.fromPastLetter ? 'Make template' : 'Add template'" :loading="addingBusy" :disabled="newTemplate.link.trim().length < 10" @click="addTemplate" />
            </div>
            <div v-if="state?.templates.length" class="text-sm space-y-1 border-t border-default pt-2">
              <div v-for="t in state.templates" :key="t.id" class="flex items-center gap-2">
                <ULink :to="docLink(t.id)" target="_blank" class="text-primary flex-1 truncate">{{ t.name }}</ULink>
                <UButton size="xs" color="neutral" variant="ghost" label="Remove from list" @click="removeTemplate(t.id)" />
              </div>
            </div>
          </div>

          <div class="grid sm:grid-cols-2 gap-3">
            <UFormField v-for="f in LETTER_FIELD_NAMES" :key="f" :label="braces(f)" :help="LETTER_FIELDS[f]" :class="big.has(f) ? 'sm:col-span-2' : ''">
              <UTextarea v-if="big.has(f)" v-model="values[f]" :rows="1" autoresize class="w-full" />
              <UInput v-else v-model="values[f]" class="w-full" />
            </UFormField>
          </div>
        </div>
      </template>
      <template #footer>
        <div class="flex justify-end gap-2 w-full">
          <UButton color="neutral" variant="ghost" label="Cancel" @click="making = false" />
          <UButton icon="i-lucide-file-plus" label="Make letter" :loading="busy" :disabled="!templateId" @click="makeLetter" />
        </div>
      </template>
    </UModal>
  </div>
</template>
