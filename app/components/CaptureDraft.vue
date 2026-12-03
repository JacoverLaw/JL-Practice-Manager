<script setup lang="ts">
import { domainOf, draftDescription, estimateMinutes, GENERIC_DOMAINS, type CaptureItemView, type DraftEntry } from '#shared/timeCapture'
import { formatHours, parseDuration } from '#shared/time'

/** One draft time entry built from a day's email and meetings on one matter, to check and add. */
export interface LoggedEntry { id: string, matterId: string, workedOn: string, minutes: number, description: string }

const props = defineProps<{ draft: DraftEntry, items: CaptureItemView[], logged: LoggedEntry[] }>()
const emit = defineEmits<{ accepted: [itemIds: string[]], dismissed: [itemIds: string[], skip: string | null] }>()
const toast = useToast()

const { options: matterOptions } = useMatterOptions()
const matterId = ref<string | undefined>(props.draft.matterId ?? undefined)
const picked = ref(new Set(props.draft.itemIds))
const chosen = computed(() => props.items.filter(i => picked.value.has(i.id)))

// Hours and description follow the ticked items until the user types over them.
const hoursTouched = ref(false)
const textTouched = ref(false)
const hours = ref(formatHours(props.draft.minutes))
const description = ref(props.draft.description)
watch(chosen, (list) => {
  if (!list.length) return
  if (!hoursTouched.value) hours.value = formatHours(estimateMinutes(list))
  if (!textTouched.value) description.value = draftDescription(list)
})
const billable = ref(true)
const minutes = computed(() => parseDuration(hours.value))

// Time already logged on this matter that day: offer to fill it in rather than add a second entry.
const sameDay = computed(() => props.logged.filter(e => e.matterId === matterId.value && e.workedOn === props.draft.workedOn))
const into = ref<string | null>(null)
watch(sameDay, (list) => {
  const blank = list.find(e => !e.description.trim())
  into.value = blank ? blank.id : null
}, { immediate: true })

const alternatives = computed(() => props.draft.alternatives
  .map(id => matterOptions.value.find(m => m.id === id))
  .filter((m): m is NonNullable<typeof m> => !!m && m.id !== matterId.value)
  .slice(0, 3))

const busy = ref(false)
async function accept() {
  if (!matterId.value) return toast.add({ title: 'Choose a matter first', color: 'warning' })
  if (!chosen.value.length) return toast.add({ title: 'Tick at least one email or meeting', color: 'warning' })
  if (!into.value && !minutes.value) return toast.add({ title: 'Enter the time as hours (0.5), a clock time (0:30) or minutes (30m)', color: 'warning' })
  busy.value = true
  try {
    const ids = chosen.value.map(i => i.id)
    await $fetch('/api/time-capture/accept', {
      method: 'POST',
      body: { itemIds: ids, matterId: matterId.value, workedOn: props.draft.workedOn, minutes: minutes.value ?? 6, description: description.value, billable: billable.value, intoEntryId: into.value }
    })
    emit('accepted', ids)
  }
  catch (e: any) {
    toast.add({ title: e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not add the time', color: 'error' })
  }
  finally {
    busy.value = false
  }
}

const firstPerson = computed(() => chosen.value.flatMap(i => i.people)[0] ?? null)
const dismissItems = computed(() => {
  const ids = chosen.value.map(i => i.id)
  const menu = [[{ label: 'Not billable: dismiss', icon: 'i-lucide-x', onSelect: () => emit('dismissed', ids, null) }]]
  const p = firstPerson.value
  if (p) {
    const extra = [{ label: `Dismiss, and always skip ${p.email}`, icon: 'i-lucide-user-x', onSelect: () => emit('dismissed', ids, p.email) }]
    const d = domainOf(p.email)
    if (!GENERIC_DOMAINS.has(d)) extra.push({ label: `Dismiss, and always skip @${d}`, icon: 'i-lucide-building', onSelect: () => emit('dismissed', ids, `@${d}`) })
    menu.push(extra)
  }
  return menu
})

function toggle(id: string, on: boolean) {
  const next = new Set(picked.value)
  if (on) next.add(id)
  else next.delete(id)
  picked.value = next
}
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const people = (i: CaptureItemView) => i.people.map(p => p.name || p.email).join(', ')
</script>

<template>
  <div class="rounded-lg border bg-default" :class="matterId ? 'border-default' : 'border-warning/60'">
    <div class="p-4 space-y-3">
      <div class="flex flex-wrap items-start gap-3">
        <div class="flex-1 min-w-64 space-y-1">
          <USelectMenu
            v-model="matterId"
            :items="matterOptions"
            :filter-fields="MATTER_FILTER_FIELDS"
            value-key="id"
            placeholder="Choose a matter"
            icon="i-lucide-briefcase"
            class="w-full"
            :color="matterId ? 'primary' : 'warning'"
            aria-label="Matter"
          />
          <p v-if="draft.reason && matterId === draft.matterId" class="text-xs text-muted">
            {{ draft.reason }}
          </p>
          <p v-else-if="!matterId" class="text-xs text-warning">
            No matter matched. Choose one, and mail from these people will go to it next time.
          </p>
          <div v-if="alternatives.length" class="flex flex-wrap items-center gap-1 text-xs">
            <span class="text-muted">{{ matterId ? 'Or:' : 'Maybe:' }}</span>
            <UButton v-for="m in alternatives" :key="m.id" size="xs" color="neutral" variant="soft" :label="m.label" class="max-w-72 truncate" @click="matterId = m.id" />
          </div>
        </div>
        <UFormField label="Hours" class="w-24" :error="!into && hours && !minutes ? 'Not a time' : undefined">
          <UInput v-model="hours" :disabled="!!into" class="w-full tabular-nums" aria-label="Hours" @input="hoursTouched = true" />
        </UFormField>
        <UCheckbox v-model="billable" label="Billable" :disabled="!!into" class="mt-7" />
      </div>

      <UTextarea v-model="description" :rows="2" autoresize class="w-full" aria-label="Description" @input="textTouched = true" />

      <div v-if="sameDay.length" class="rounded-md bg-elevated/50 px-3 py-2 text-sm space-y-1">
        <p class="text-muted">
          Already logged on this matter that day:
        </p>
        <URadioGroup
          v-model="into"
          :items="[
            { label: 'Add as a new entry', value: null },
            ...sameDay.map(e => ({ label: `Add the description to the ${formatHours(e.minutes)} h entry${e.description.trim() ? `: “${e.description.slice(0, 80)}${e.description.length > 80 ? '…' : ''}”` : ' (no description yet)'}`, value: e.id }))
          ]"
          size="sm"
        />
      </div>

      <ul class="divide-y divide-default border-t border-default">
        <li v-for="i in items" :key="i.id" class="flex items-start gap-3 py-2 text-sm">
          <UCheckbox :model-value="picked.has(i.id)" class="mt-0.5" :aria-label="`Include ${i.subject || 'this item'}`" @update:model-value="v => toggle(i.id, !!v)" />
          <UIcon :name="i.source === 'gmail' ? 'i-lucide-send' : 'i-lucide-calendar'" class="size-4 mt-0.5 text-muted shrink-0" />
          <div class="min-w-0 flex-1" :class="picked.has(i.id) ? '' : 'opacity-50'">
            <div class="flex flex-wrap gap-x-2">
              <span class="font-medium text-highlighted truncate">{{ i.subject || '(no subject)' }}</span>
              <span class="text-muted tabular-nums">{{ time.format(new Date(i.occurredAt)) }}<template v-if="i.durationMinutes"> · {{ formatHours(i.durationMinutes) }} h</template></span>
            </div>
            <div class="text-xs text-muted truncate">
              {{ i.source === 'gmail' ? 'To' : 'With' }} {{ people(i) || 'nobody else' }}<template v-if="i.snippet">
                · {{ i.snippet }}
              </template>
            </div>
          </div>
        </li>
      </ul>
    </div>
    <div class="flex items-center gap-2 border-t border-default px-4 py-2.5 bg-elevated/30 rounded-b-lg">
      <UButton :label="into ? 'Add to that entry' : 'Add time'" icon="i-lucide-check" :loading="busy" @click="accept" />
      <UDropdownMenu :items="dismissItems">
        <UButton color="neutral" variant="ghost" label="Not billable" trailing-icon="i-lucide-chevron-down" />
      </UDropdownMenu>
      <span class="flex-1" />
      <span class="text-xs text-muted">{{ chosen.length }} of {{ items.length }} included</span>
    </div>
  </div>
</template>
