<script setup lang="ts">
import { CLIENT_STATUSES, INTAKE_PARTY_ROLES, INTAKE_SOURCES, INTAKE_STAGES, isOpenStage } from '#shared/intake'
import { formatCents, parseDollars } from '#shared/practice'

definePageMeta({ area: 'practice' })

const route = useRoute()
const toast = useToast()
const { data, refresh, error } = await useFetch(() => `/api/intakes/${route.params.id}`)
if (error.value) throw createError({ statusCode: 404, statusMessage: 'Prospect not found', fatal: true })
const { data: options } = await useFetch('/api/practice/options')

const d = computed(() => data.value!)
const intake = computed(() => d.value.intake)
const open = computed(() => isOpenStage(intake.value.stage))
const errMsg = (e: any, fallback: string) => e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || fallback

// ── Details ─────────────────────────────────────────────────────────────
const details = reactive({
  title: '', description: '', marks: '', goodsServices: '', deadline: '',
  source: undefined as string | undefined, referredBy: '', personId: undefined as string | undefined,
  otherParties: [] as { name: string, role: string }[]
})
const consult = reactive({ at: '', notes: '' })
const fee = reactive({ templateId: undefined as string | undefined, billingMode: 'hourly' as 'hourly' | 'flat_fee' | 'mixed', hourlyRate: '', flatFee: '' })

/** "2026-12-10T16:00:00Z" to the value a datetime-local input wants, in this browser's time. */
function toLocalInput(iso: string | null) {
  if (!iso) return ''
  const t = new Date(iso)
  return new Date(t.getTime() - t.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
function load() {
  const i = intake.value
  Object.assign(details, {
    title: i.title, description: i.description ?? '', marks: i.marks ?? '', goodsServices: i.goodsServices ?? '',
    deadline: i.deadline ?? '', source: i.source ?? undefined, referredBy: i.referredBy ?? '',
    personId: i.personId ?? undefined, otherParties: i.otherParties.map(p => ({ ...p }))
  })
  Object.assign(consult, { at: toLocalInput(i.consultAt as string | null), notes: i.consultNotes ?? '' })
  Object.assign(fee, {
    templateId: i.templateId ?? undefined, billingMode: i.billingMode ?? 'hourly',
    hourlyRate: i.hourlyRateCents == null ? '' : (i.hourlyRateCents / 100).toFixed(2),
    flatFee: i.flatFeeCents == null ? '' : (i.flatFeeCents / 100).toFixed(2)
  })
}
watch(intake, load, { immediate: true })

const saving = ref<string | null>(null)
async function patch(part: string, body: Record<string, unknown>, done = 'Saved') {
  saving.value = part
  try {
    await $fetch(`/api/intakes/${intake.value.id}`, { method: 'PATCH', body })
    await refresh()
    toast.add({ title: done, color: 'success' })
  }
  catch (e: any) {
    toast.add({ title: errMsg(e, 'Could not save'), color: 'error' })
  }
  finally {
    saving.value = null
  }
}
const saveDetails = () => patch('details', {
  ...details,
  otherParties: details.otherParties.filter(p => p.name.trim()),
  personId: details.personId ?? null
}, d.value.intake.conflictClearedAt ? 'Saved. Run the conflict check again if you changed names.' : 'Saved')
// ── Consult from the Calendar, and the meeting notes ────────────────────
interface CalendarHit { id: string, summary: string, start: string, end: string | null, attendees: string[], url: string | null }
const calOpen = ref(false)
const calBusy = ref(false)
const calError = ref('')
const events = ref<CalendarHit[]>([])
async function findOnCalendar() {
  calOpen.value = true
  calBusy.value = true
  calError.value = ''
  try {
    events.value = (await $fetch<{ events: CalendarHit[] }>(`/api/intakes/${intake.value.id}/calendar`)).events
  }
  catch (e: any) {
    calError.value = errMsg(e, 'The Calendar could not be read')
  }
  finally {
    calBusy.value = false
  }
}
async function useEvent(e: CalendarHit) {
  calOpen.value = false
  await patch('consult', { consultAt: e.start, consultEventId: e.id }, 'Consult time taken from the Calendar')
}
const notesOpen = ref(false)

const saveConsult = () => patch('consult', { consultAt: consult.at ? new Date(consult.at).toISOString() : null, consultNotes: consult.notes })
const templates = computed(() => (options.value?.templates ?? []).map(t => ({ ...t, label: t.name, description: undefined })))
watch(() => fee.templateId, (id) => {
  const t = templates.value.find(x => x.id === id)
  if (!t) return
  fee.billingMode = t.billingMode
  fee.hourlyRate = t.hourlyRateCents == null ? '' : (t.hourlyRateCents / 100).toFixed(2)
  fee.flatFee = t.flatFeeCents == null ? '' : (t.flatFeeCents / 100).toFixed(2)
})
const saveFee = () => patch('fee', {
  templateId: fee.templateId ?? null,
  billingMode: fee.billingMode,
  hourlyRateCents: fee.billingMode === 'flat_fee' ? null : parseDollars(fee.hourlyRate),
  flatFeeCents: fee.billingMode === 'hourly' ? null : parseDollars(fee.flatFee)
})
const setLetter = (body: { letterSent?: boolean, letterSigned?: boolean }) => patch('letter', body, body.letterSigned ? 'Marked signed. Ready to open as a client.' : 'Saved')

// ── Conflict check ──────────────────────────────────────────────────────
const extraTerms = ref<string[]>([])
const checking = ref(false)
const reviewed = ref(false)
const clearNotes = ref('')
async function runCheck() {
  checking.value = true
  try {
    await $fetch(`/api/intakes/${intake.value.id}/conflict`, { method: 'POST', body: { extraTerms: extraTerms.value } })
    reviewed.value = false
    await refresh()
  }
  catch (e: any) {
    toast.add({ title: errMsg(e, 'The conflict check could not run'), color: 'error' })
  }
  finally {
    checking.value = false
  }
}
async function clearCheck() {
  try {
    await $fetch(`/api/intakes/${intake.value.id}/clear`, { method: 'POST', body: { notes: clearNotes.value } })
    await refresh()
    toast.add({ title: 'Conflict check cleared', color: 'success' })
  }
  catch (e: any) {
    toast.add({ title: errMsg(e, 'Could not clear the check'), color: 'error' })
  }
}

// ── Close and reopen ────────────────────────────────────────────────────
const closing = ref(false)
const closeForm = reactive({ outcome: 'not_hired' as 'not_hired' | 'declined', reason: '' })
async function closeIntake() {
  try {
    await $fetch(`/api/intakes/${intake.value.id}/close`, { method: 'POST', body: closeForm })
    closing.value = false
    await refresh()
    toast.add({ title: 'Prospect closed. They stay in your contacts for conflict checks.', color: 'success' })
  }
  catch (e: any) {
    toast.add({ title: errMsg(e, 'Could not close'), color: 'error' })
  }
}
async function reopen() {
  try {
    await $fetch(`/api/intakes/${intake.value.id}/reopen`, { method: 'POST' })
    await refresh()
    toast.add({ title: 'Back on the board. Run the conflict check again.', color: 'success' })
  }
  catch (e: any) {
    toast.add({ title: errMsg(e, 'Could not reopen'), color: 'error' })
  }
}

const status = computed(() => {
  if (intake.value.stage === 'converted') return CLIENT_STATUSES.client
  if (!open.value) return { label: INTAKE_STAGES[intake.value.stage].label, color: 'neutral' as const }
  return CLIENT_STATUSES.prospect
})
const stepClass = (state: string) => state === 'done'
  ? 'bg-success/10 text-success'
  : state === 'now' ? 'bg-primary/10 text-primary' : 'text-muted'
const peopleItems = computed(() => d.value.people.map(p => ({ label: p.displayName, value: p.id })))
const roles = INTAKE_PARTY_ROLES as readonly string[] as string[]
const when = (iso: string | Date | null) => iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar :title="d.contact.displayName">
        <template #leading>
          <UButton icon="i-lucide-arrow-left" color="neutral" variant="ghost" to="/intake" aria-label="Back to intake" />
        </template>
        <template #trailing>
          <UBadge :color="status.color" variant="subtle" :label="status.label" />
        </template>
        <template #right>
          <template v-if="open">
            <UButton color="neutral" variant="ghost" label="Not hired…" icon="i-lucide-circle-x" @click="closing = true" />
            <UButton
              label="Open as client"
              icon="i-lucide-user-check"
              :disabled="!intake.conflictClearedAt || !d.checkCurrent"
              @click="navigateTo(`/intake/${intake.id}/open`)"
              :title="intake.conflictClearedAt ? '' : 'Clear the conflict check first'"
            />
          </template>
          <UButton v-else-if="d.matter" icon="i-lucide-briefcase" :label="`Open matter ${d.matter.number}`" :to="`/matters/${d.matter.id}`" />
          <UButton v-else color="neutral" variant="outline" icon="i-lucide-rotate-ccw" label="Reopen" @click="reopen" />
        </template>
      </AppNavbar>
    </template>

    <template #body>
      <div class="space-y-5 max-w-7xl">
        <div class="text-sm text-muted flex flex-wrap gap-x-3 gap-y-1">
          <NuxtLink :to="`/contacts/${d.contact.id}`" class="hover:underline">{{ d.contact.displayName }}</NuxtLink>
          <span v-if="d.person">Contact: <NuxtLink :to="`/contacts/${d.person.id}`" class="hover:underline">{{ d.person.displayName }}</NuxtLink></span>
          <span v-if="(d.person ?? d.contact).email">{{ (d.person ?? d.contact).email }}</span>
          <span v-if="(d.person ?? d.contact).phone">{{ (d.person ?? d.contact).phone }}</span>
          <span v-if="intake.source">{{ intake.source }}<template v-if="intake.referredBy">, {{ intake.referredBy }}</template></span>
        </div>

        <UAlert
          v-if="!open && intake.stage !== 'converted'"
          color="neutral"
          variant="subtle"
          icon="i-lucide-archive"
          :title="`${INTAKE_STAGES[intake.stage].label}${intake.closedReason ? ': ' + intake.closedReason : ''}`"
          description="They stay in your contacts and in conflict checks as a prospective client who did not hire you."
        />

        <ol class="grid grid-cols-2 sm:grid-cols-5 rounded-lg border border-default overflow-hidden">
          <li v-for="(s, n) in d.steps" :key="s.name" class="px-3 py-2 border-r border-default last:border-r-0" :class="stepClass(s.state)">
            <div class="text-xs font-semibold">
              {{ s.state === 'done' ? 'Done' : s.state === 'now' ? 'Next' : `Step ${n + 1}` }}
            </div>
            <div class="text-sm font-medium">
              {{ s.name }}
            </div>
          </li>
        </ol>

        <div class="grid gap-5 lg:grid-cols-2 items-start">
          <div class="space-y-5">
            <UCard>
              <template #header>
                <h2 class="font-semibold">
                  Intake details
                </h2>
              </template>
              <form class="space-y-3" @submit.prevent="saveDetails">
                <fieldset :disabled="!open" class="space-y-3">
                  <UFormField label="What they need" required>
                    <UInput v-model="details.title" class="w-full" />
                  </UFormField>
                  <UFormField v-if="d.contact.type === 'company'" label="Person you deal with" hint="Signs the engagement letter">
                    <USelect v-model="details.personId" :items="peopleItems" placeholder="Choose someone at the company" class="w-full" />
                  </UFormField>
                  <UFormField label="Notes on what they want">
                    <UTextarea v-model="details.description" :rows="3" autoresize class="w-full" />
                  </UFormField>
                  <div class="grid sm:grid-cols-2 gap-3">
                    <UFormField label="Marks" hint="One per line">
                      <UTextarea v-model="details.marks" :rows="2" autoresize placeholder="e.g. EMBER & OAK" class="w-full" />
                    </UFormField>
                    <UFormField label="Goods and services">
                      <UTextarea v-model="details.goodsServices" :rows="2" autoresize class="w-full" />
                    </UFormField>
                  </div>
                  <div class="grid sm:grid-cols-3 gap-3">
                    <UFormField label="Deadline">
                      <UInput v-model="details.deadline" placeholder="e.g. opening March 2027" class="w-full" />
                    </UFormField>
                    <UFormField label="How they found you">
                      <USelect v-model="details.source" :items="(INTAKE_SOURCES as readonly string[] as string[])" placeholder="Choose" class="w-full" />
                    </UFormField>
                    <UFormField label="Referred by">
                      <UInput v-model="details.referredBy" class="w-full" />
                    </UFormField>
                  </div>
                  <div>
                    <div class="text-sm font-medium mb-1">
                      Other people involved
                    </div>
                    <p class="text-xs text-muted mb-2">
                      Such as the owner of a conflicting mark or the other side. They are searched in the conflict check.
                    </p>
                    <div class="space-y-2">
                      <div v-for="(p, n) in details.otherParties" :key="n" class="flex gap-2">
                        <UInput v-model="p.name" placeholder="Name" class="flex-1" />
                        <USelect v-model="p.role" :items="roles" class="w-56" />
                        <UButton color="neutral" variant="ghost" icon="i-lucide-x" aria-label="Remove" @click="details.otherParties.splice(n, 1)" />
                      </div>
                      <UButton color="neutral" variant="outline" size="sm" icon="i-lucide-plus" label="Add a name" @click="details.otherParties.push({ name: '', role: 'Opposing party' })" />
                    </div>
                  </div>
                </fieldset>
                <div v-if="open" class="flex justify-end">
                  <UButton type="submit" label="Save details" :loading="saving === 'details'" />
                </div>
              </form>
            </UCard>

            <UCard>
              <template #header>
                <h2 class="font-semibold">
                  Consult
                </h2>
              </template>
              <form class="space-y-3" @submit.prevent="saveConsult">
                <fieldset :disabled="!open" class="space-y-3">
                  <UFormField label="When" :hint="intake.consultEventId ? 'From your Calendar' : undefined">
                    <div class="flex flex-wrap items-center gap-2">
                      <UInput v-model="consult.at" type="datetime-local" class="w-64" />
                      <UButton v-if="open" color="neutral" variant="outline" icon="i-lucide-calendar-search" label="Find on Calendar" @click="findOnCalendar" />
                    </div>
                  </UFormField>
                  <UFormField label="Notes from the consult and later meetings">
                    <UTextarea v-model="consult.notes" :rows="5" autoresize class="w-full" placeholder="What you learned, what you quoted, what to ask next" />
                  </UFormField>
                </fieldset>
                <div v-if="open" class="flex justify-end gap-2">
                  <UButton color="neutral" variant="outline" icon="i-lucide-sparkles" label="Pull in meeting notes" @click="notesOpen = true" />
                  <UButton type="submit" label="Save consult" :loading="saving === 'consult'" />
                </div>
              </form>
            </UCard>
          </div>

          <div class="space-y-5">
            <UCard>
              <template #header>
                <div class="flex items-baseline justify-between gap-2">
                  <h2 class="font-semibold">
                    Conflict check
                  </h2>
                  <span class="text-sm text-muted">
                    <template v-if="intake.conflictClearedAt">Cleared {{ when(intake.conflictClearedAt) }}</template>
                    <template v-else-if="d.check">Run {{ when(d.check.at) }}, not cleared</template>
                    <template v-else>Not run</template>
                  </span>
                </div>
              </template>
              <div class="space-y-4">
                <div>
                  <div class="text-sm font-medium mb-1.5">
                    Names searched
                  </div>
                  <div class="flex flex-wrap gap-1.5">
                    <UBadge v-for="t in d.terms" :key="t" color="neutral" variant="subtle" :label="t" />
                  </div>
                  <p class="text-xs text-muted mt-1">
                    Every contact, matter, matter party and past prospect is searched, including prospects who never hired you.
                  </p>
                </div>
                <template v-if="open">
                  <UInputTags v-model="extraTerms" placeholder="Other names, such as a former company name. Press Enter after each." class="w-full" />
                  <UButton
                    color="neutral"
                    variant="outline"
                    icon="i-lucide-scan-search"
                    :label="d.check && !d.checkCurrent ? 'Run again, the names changed' : d.check ? 'Run again' : 'Run conflict check'"
                    :loading="checking"
                    @click="runCheck"
                  />
                </template>
                <template v-if="d.check">
                  <UAlert v-if="!d.checkCurrent" color="warning" variant="subtle" icon="i-lucide-triangle-alert" title="Names were added since this search. Run it again." />
                  <ConflictResults :results="(d.check.results as any)" />
                  <div v-if="open && d.checkCurrent && !intake.conflictClearedAt" class="space-y-3 border-t border-default pt-3">
                    <UTextarea v-model="clearNotes" :rows="2" autoresize placeholder="Notes on what you reviewed (optional)" class="w-full" />
                    <UCheckbox v-model="reviewed" label="I reviewed these results and there is no conflict" />
                    <UButton label="Clear conflict check" icon="i-lucide-shield-check" :disabled="!reviewed" @click="clearCheck" />
                  </div>
                  <p v-if="d.check.notes" class="text-sm text-muted">
                    Notes: {{ d.check.notes }}
                  </p>
                </template>
              </div>
            </UCard>

            <UCard>
              <template #header>
                <h2 class="font-semibold">
                  Fee and engagement letter
                </h2>
              </template>
              <div class="space-y-4">
                <form class="space-y-3" @submit.prevent="saveFee">
                  <fieldset :disabled="!open" class="space-y-3">
                    <UFormField label="Package" hint="Optional">
                      <USelectMenu v-model="fee.templateId" :items="templates" value-key="id" placeholder="Choose a standard package" icon="i-lucide-package" clear class="w-full" />
                    </UFormField>
                    <div class="grid sm:grid-cols-3 gap-3">
                      <UFormField label="Billing">
                        <USelect v-model="fee.billingMode" :items="[{ label: 'Hourly', value: 'hourly' }, { label: 'Flat fee', value: 'flat_fee' }, { label: 'Mixed', value: 'mixed' }]" class="w-full" />
                      </UFormField>
                      <UFormField v-if="fee.billingMode !== 'flat_fee'" label="Hourly rate">
                        <UInput v-model="fee.hourlyRate" inputmode="decimal" placeholder="0.00" class="w-full">
                          <template #leading>
                            <span class="text-muted">$</span>
                          </template>
                        </UInput>
                      </UFormField>
                      <UFormField v-if="fee.billingMode !== 'hourly'" label="Flat fee">
                        <UInput v-model="fee.flatFee" inputmode="decimal" placeholder="0.00" class="w-full">
                          <template #leading>
                            <span class="text-muted">$</span>
                          </template>
                        </UInput>
                      </UFormField>
                    </div>
                  </fieldset>
                  <div v-if="open" class="flex justify-end">
                    <UButton type="submit" color="neutral" variant="outline" label="Save fee" :loading="saving === 'fee'" />
                  </div>
                </form>

                <div class="border-t border-default pt-3 space-y-2">
                  <div class="flex items-center justify-between gap-2 text-sm">
                    <span>Engagement letter sent</span>
                    <span v-if="intake.letterSentAt" class="text-muted">{{ when(intake.letterSentAt) }}</span>
                    <UButton v-else-if="open" size="sm" color="neutral" variant="outline" label="Mark sent" :disabled="!intake.conflictClearedAt" @click="setLetter({ letterSent: true })" />
                  </div>
                  <div class="flex items-center justify-between gap-2 text-sm">
                    <span>Signed by the client</span>
                    <span v-if="intake.letterSignedAt" class="text-success font-medium">{{ when(intake.letterSignedAt) }}</span>
                    <UButton v-else-if="open" size="sm" color="neutral" variant="outline" label="Mark signed" :disabled="!intake.conflictClearedAt" @click="setLetter({ letterSigned: true })" />
                  </div>
                  <p class="text-xs text-muted">
                    Send the letter as you do today for now. Making it from your Google Docs template, and spotting the signed copy, come in the next update.
                  </p>
                  <p v-if="intake.flatFeeCents || intake.hourlyRateCents" class="text-xs text-muted">
                    Quoted: {{ intake.flatFeeCents ? `${formatCents(intake.flatFeeCents)} flat` : '' }}{{ intake.flatFeeCents && intake.hourlyRateCents ? ' plus ' : '' }}{{ intake.hourlyRateCents ? `${formatCents(intake.hourlyRateCents)} per hour` : '' }}
                  </p>
                </div>
              </div>
            </UCard>
          </div>
        </div>
      </div>

      <UModal v-model:open="calOpen" title="Find the consult on your Calendar" description="Events from six weeks ago to three months ahead with this prospect as a guest or in the title.">
        <template #body>
          <div v-if="calBusy" class="py-8 text-center text-sm text-muted">
            Looking at your Calendar…
          </div>
          <UAlert v-else-if="calError" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="calError" />
          <div v-else class="divide-y divide-default rounded-lg border border-default">
            <button v-for="e in events" :key="e.id" type="button" class="w-full text-left p-3 hover:bg-elevated/60" @click="useEvent(e)">
              <div class="flex items-baseline justify-between gap-3">
                <span class="text-sm font-medium truncate">{{ e.summary }}</span>
                <span class="text-xs text-muted shrink-0">{{ when(e.start) }}</span>
              </div>
              <div v-if="e.attendees.length" class="text-xs text-muted truncate">
                With {{ e.attendees.join(', ') }}
              </div>
            </button>
            <p v-if="!events.length" class="p-4 text-sm text-muted">
              Nothing found. Type the time in instead.
            </p>
          </div>
        </template>
      </UModal>

      <IntakeNotesModal v-model:open="notesOpen" :intake="intake" @saved="refresh" />

      <UModal v-model:open="closing" title="Close this prospect" description="They stay in your contacts and in conflict checks. You can reopen them later.">
        <template #body>
          <div class="space-y-4">
            <URadioGroup
              v-model="closeForm.outcome"
              :items="[{ label: 'Did not hire you', value: 'not_hired' }, { label: 'You declined the work', value: 'declined' }]"
            />
            <UFormField label="Reason" hint="Optional">
              <UInput v-model="closeForm.reason" placeholder="e.g. went with another firm, budget, conflict" class="w-full" />
            </UFormField>
          </div>
        </template>
        <template #footer>
          <div class="flex justify-end gap-2 w-full">
            <UButton color="neutral" variant="ghost" label="Cancel" @click="closing = false" />
            <UButton label="Close prospect" @click="closeIntake" />
          </div>
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
