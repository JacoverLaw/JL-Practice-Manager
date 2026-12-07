<script setup lang="ts">
import { INTAKE_PARTY_ROLES } from '#shared/intake'
import { SUGGEST_FIELDS, type SuggestField } from '#shared/intakeSources'
import { parseDollars } from '#shared/practice'

/**
 * Pulls the consult's meeting notes into the prospect: pick the Notion AI
 * meeting note (or paste notes), Claude suggests changes, and the user ticks
 * the ones to keep. Only the ticked ones are saved.
 */
const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{
  intake: {
    id: string
    consultNotes: string | null
    otherParties: { name: string, role: string }[]
    conflictClearedAt: string | Date | null
    [k: string]: unknown
  }
}>()
const emit = defineEmits<{ saved: [] }>()
const toast = useToast()

interface NoteHit { id: string, title: string, at: string, ready: boolean, matched: boolean }
interface Suggestions {
  note: { id: string, title: string, at: string } | null
  summary: string
  changes: { field: SuggestField, value: string, why: string }[]
  newParties: { name: string, role: string, why: string }[]
  followUps: string[]
}

const step = ref<'pick' | 'reading' | 'review'>('pick')
const tab = ref<'notion' | 'paste'>('notion')
const notes = ref<NoteHit[]>([])
const connected = ref(true)
const listing = ref(false)
const listError = ref('')
const pasted = ref('')
const error = ref('')
const result = ref<Suggestions | null>(null)
const keep = reactive({ summary: true, changes: [] as boolean[], parties: [] as boolean[] })
const saving = ref(false)

watch(open, async (on) => {
  if (!on) return
  step.value = 'pick'
  error.value = ''
  pasted.value = ''
  result.value = null
  listing.value = true
  listError.value = ''
  try {
    const res = await $fetch<{ connected: boolean, notes: NoteHit[] }>(`/api/intakes/${props.intake.id}/meeting-notes`)
    connected.value = res.connected
    notes.value = res.notes
    tab.value = res.connected ? 'notion' : 'paste'
  }
  catch (e: any) {
    listError.value = e?.data?.statusMessage || 'Notion could not be read'
    tab.value = 'paste'
  }
  finally {
    listing.value = false
  }
})

async function read(body: { meetingNoteId?: string, text?: string }) {
  step.value = 'reading'
  error.value = ''
  try {
    const r = await $fetch<Suggestions>(`/api/intakes/${props.intake.id}/suggest`, { method: 'POST', body })
    result.value = r
    keep.summary = !!r.summary
    keep.changes = r.changes.map(() => true)
    keep.parties = r.newParties.map(() => true)
    step.value = 'review'
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Claude could not read the notes'
    step.value = 'pick'
  }
}

const label = (f: SuggestField) => SUGGEST_FIELDS[f]
const nothing = computed(() => !!result.value && !result.value.summary && !result.value.changes.length && !result.value.newParties.length)
const addsNames = computed(() => !!result.value?.newParties.some((_, n) => keep.parties[n]) || !!result.value?.changes.some((c, n) => keep.changes[n] && c.field === 'marks'))
const current = (f: SuggestField) => {
  const i = props.intake as Record<string, any>
  if (f === 'billingMode') return BILLING.find(b => b.value === i.billingMode)?.label ?? ''
  if (f === 'hourlyRate') return i.hourlyRateCents == null ? '' : `$${(i.hourlyRateCents / 100).toFixed(2)}`
  if (f === 'flatFee') return i.flatFeeCents == null ? '' : `$${(i.flatFeeCents / 100).toFixed(2)}`
  return String(i[f] ?? '')
}
const BILLING = [{ label: 'Hourly', value: 'hourly' }, { label: 'Flat fee', value: 'flat_fee' }, { label: 'Mixed', value: 'mixed' }]
const roles = INTAKE_PARTY_ROLES as readonly string[] as string[]
const when = (iso: string) => iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''

async function apply() {
  const r = result.value!
  const body: Record<string, unknown> = {}
  r.changes.forEach((c, n) => {
    if (!keep.changes[n]) return
    if (c.field === 'hourlyRate') body.hourlyRateCents = parseDollars(c.value.replace(/[$,\s]/g, ''))
    else if (c.field === 'flatFee') body.flatFeeCents = parseDollars(c.value.replace(/[$,\s]/g, ''))
    else body[c.field] = c.value
  })
  const parties = r.newParties.filter((_, n) => keep.parties[n]).map(p => ({ name: p.name, role: p.role }))
  if (parties.length) body.otherParties = [...props.intake.otherParties, ...parties]
  if (keep.summary && r.summary) {
    const head = r.note ? `${r.note.title}${r.note.at ? ` (${when(r.note.at)})` : ''}` : `Notes read ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
    const next = r.followUps.length ? `\nNext:\n${r.followUps.map(f => `- ${f}`).join('\n')}` : ''
    body.consultNotes = [props.intake.consultNotes?.trim(), `${head}\n${r.summary}${next}`].filter(Boolean).join('\n\n')
  }
  if (r.note) body.meetingNoteId = r.note.id
  saving.value = true
  try {
    await $fetch(`/api/intakes/${props.intake.id}`, { method: 'PATCH', body })
    open.value = false
    emit('saved')
    toast.add({ title: addsNames.value && props.intake.conflictClearedAt ? 'Saved. New names were added, so run the conflict check again.' : 'Saved', color: 'success' })
  }
  catch (e: any) {
    toast.add({ title: e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save', color: 'error' })
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <UModal v-model:open="open" title="Pull in meeting notes" description="Claude reads the notes and suggests changes. Only the ones you tick are saved." :ui="{ content: 'sm:max-w-3xl' }">
    <template #body>
      <div v-if="step === 'reading'" class="py-12 flex flex-col items-center gap-2 text-muted text-sm">
        <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin" />
        Claude is reading the notes…
      </div>

      <div v-else-if="step === 'pick'" class="space-y-4">
        <UTabs v-model="tab" :items="[{ label: 'Notion meeting notes', value: 'notion', icon: 'i-lucide-notebook-pen' }, { label: 'Paste notes', value: 'paste', icon: 'i-lucide-clipboard-paste' }]" :content="false" size="sm" />
        <template v-if="tab === 'notion'">
          <div v-if="listing" class="py-6 text-center text-sm text-muted">
            Looking in Notion…
          </div>
          <UAlert v-else-if="listError" color="warning" variant="subtle" icon="i-lucide-triangle-alert" :title="listError" />
          <UAlert v-else-if="!connected" color="neutral" variant="subtle" icon="i-lucide-info" title="Notion is not connected" description="Connect it under Settings, Integrations, or paste the notes." />
          <template v-else>
            <p class="text-xs text-muted">
              AI meeting notes the Notion connection can see. Notes that name this prospect come first. If yours is missing, share the page it sits in with the app's Notion connection, or paste it.
            </p>
            <div class="max-h-96 overflow-y-auto divide-y divide-default rounded-lg border border-default">
              <button v-for="n in notes" :key="n.id" type="button" class="w-full text-left p-3 hover:bg-elevated/60 flex items-center gap-3" @click="read({ meetingNoteId: n.id })">
                <UIcon name="i-lucide-notebook-pen" class="size-4 text-muted shrink-0" />
                <div class="min-w-0 flex-1">
                  <div class="text-sm font-medium truncate">
                    {{ n.title }}
                  </div>
                  <div class="text-xs text-muted">
                    {{ when(n.at) }}
                  </div>
                </div>
                <UBadge v-if="n.matched" size="sm" color="primary" variant="subtle" label="Names them" />
                <UBadge v-if="!n.ready" size="sm" color="neutral" variant="subtle" label="Not finished" />
              </button>
              <p v-if="!notes.length" class="p-4 text-sm text-muted">
                No AI meeting notes found.
              </p>
            </div>
          </template>
        </template>
        <template v-else>
          <UTextarea v-model="pasted" :rows="12" class="w-full" placeholder="Paste the meeting summary, transcript or your own notes" />
          <div class="flex justify-end">
            <UButton icon="i-lucide-sparkles" label="Read it" :disabled="pasted.trim().length < 20" @click="read({ text: pasted })" />
          </div>
        </template>
        <UAlert v-if="error" color="error" variant="subtle" :title="error" icon="i-lucide-circle-alert" />
      </div>

      <div v-else-if="result" class="space-y-5">
        <p v-if="result.note" class="text-sm text-muted">
          From <span class="font-medium text-default">{{ result.note.title }}</span><template v-if="result.note.at">, {{ when(result.note.at) }}</template>
        </p>
        <UAlert v-if="nothing" color="neutral" variant="subtle" icon="i-lucide-info" title="Nothing new in these notes" />

        <section v-if="result.summary" class="space-y-2">
          <UCheckbox v-model="keep.summary" label="Add a summary to the consult notes" />
          <UTextarea v-model="result.summary" :rows="5" autoresize class="w-full" :disabled="!keep.summary" />
          <div v-if="result.followUps.length" class="text-sm">
            <div class="text-xs text-muted mb-1">
              Next steps (added under the summary)
            </div>
            <ul class="list-disc pl-5 space-y-0.5">
              <li v-for="(f, n) in result.followUps" :key="n">
                {{ f }}
              </li>
            </ul>
          </div>
        </section>

        <section v-if="result.changes.length" class="space-y-2">
          <h3 class="text-sm font-semibold">
            Changes to the intake
          </h3>
          <div v-for="(c, n) in result.changes" :key="c.field" class="rounded-lg border border-default p-3 space-y-1.5">
            <UCheckbox v-model="keep.changes[n]" :label="label(c.field)" :description="c.why" />
            <div v-if="current(c.field)" class="text-xs text-muted line-through whitespace-pre-line">
              {{ current(c.field) }}
            </div>
            <USelect v-if="c.field === 'billingMode'" v-model="c.value" :items="BILLING" class="w-56" :disabled="!keep.changes[n]" />
            <UInput v-else-if="c.field === 'hourlyRate' || c.field === 'flatFee'" v-model="c.value" inputmode="decimal" class="w-56" :disabled="!keep.changes[n]">
              <template #leading>
                <span class="text-muted">$</span>
              </template>
            </UInput>
            <UTextarea v-else v-model="c.value" :rows="1" autoresize class="w-full" :disabled="!keep.changes[n]" />
          </div>
        </section>

        <section v-if="result.newParties.length" class="space-y-2">
          <h3 class="text-sm font-semibold">
            People to add to the conflict check
          </h3>
          <div v-for="(p, n) in result.newParties" :key="n" class="flex items-start gap-3">
            <UCheckbox v-model="keep.parties[n]" class="mt-2" />
            <div class="flex-1 space-y-1">
              <div class="flex gap-2">
                <UInput v-model="p.name" class="flex-1" :disabled="!keep.parties[n]" />
                <USelect v-model="p.role" :items="roles" class="w-56" :disabled="!keep.parties[n]" />
              </div>
              <p class="text-xs text-muted">
                {{ p.why }}
              </p>
            </div>
          </div>
        </section>

        <UAlert
          v-if="addsNames && props.intake.conflictClearedAt"
          color="warning"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          title="This adds names, so the conflict check will need to be run and cleared again."
        />
      </div>
    </template>
    <template #footer>
      <div class="flex justify-end gap-2 w-full">
        <UButton v-if="step === 'review'" color="neutral" variant="ghost" label="Back" class="mr-auto" @click="step = 'pick'" />
        <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
        <UButton v-if="step === 'review' && !nothing" label="Save ticked changes" :loading="saving" @click="apply" />
      </div>
    </template>
  </UModal>
</template>
