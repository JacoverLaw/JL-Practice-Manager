<script setup lang="ts">
import { formatHours, parseDuration } from '#shared/time'
import { formatCents, parseDollars } from '#shared/practice'

/** Add or edit a time entry. */
export interface TimeEntryRow {
  id: string
  matterId: string
  workedOn: string
  minutes: number
  description: string
  billable: boolean
  rateCents: number | null
}

const props = defineProps<{ entry?: TimeEntryRow | null, matterId?: string }>()
const emit = defineEmits<{ saved: [], cancel: [] }>()

const { options: matterOptions, load: loadMatters } = useMatterOptions()
await loadMatters()

const form = reactive({
  matterId: props.entry?.matterId ?? props.matterId,
  workedOn: props.entry?.workedOn ?? today(),
  duration: props.entry ? formatHours(props.entry.minutes) : '',
  description: props.entry?.description ?? '',
  billable: props.entry?.billable ?? true,
  rate: props.entry?.rateCents == null ? '' : (props.entry.rateCents / 100).toFixed(2)
})
const minutes = computed(() => parseDuration(form.duration))
const busy = ref(false)
const error = ref('')

async function save() {
  error.value = ''
  if (!form.matterId) return void (error.value = 'Choose a matter')
  if (!minutes.value) return void (error.value = 'Enter the time as hours (1.5), a clock time (1:30) or minutes (90m)')
  busy.value = true
  try {
    const body = { matterId: form.matterId, workedOn: form.workedOn, minutes: minutes.value, description: form.description, billable: form.billable }
    if (props.entry) {
      // The rate is only sent when the user changed it, so moving matters can pick up the new matter's rate.
      const rateCents = parseDollars(form.rate)
      await $fetch(`/api/time-entries/${props.entry.id}`, { method: 'PATCH', body: rateCents === props.entry.rateCents ? body : { ...body, rateCents } })
    }
    else {
      await $fetch('/api/time-entries', { method: 'POST', body })
    }
    emit('saved')
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save the time entry'
  }
  finally {
    busy.value = false
  }
}

const confirmDelete = ref(false)
async function remove() {
  busy.value = true
  try {
    await $fetch(`/api/time-entries/${props.entry!.id}`, { method: 'DELETE' })
    emit('saved')
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not delete the time entry'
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
        <UInput v-model="form.workedOn" type="date" class="w-full" />
      </UFormField>
      <UFormField label="Time" :hint="minutes ? `${formatHours(minutes)} h` : '1.5, 1:30 or 90m'">
        <UInput v-model="form.duration" placeholder="0.0" inputmode="decimal" class="w-full" />
      </UFormField>
    </div>
    <UFormField label="Description">
      <UTextarea v-model="form.description" :rows="3" autoresize class="w-full" placeholder="What was done" />
    </UFormField>
    <div class="flex items-center gap-4">
      <USwitch v-model="form.billable" label="Billable" />
      <UFormField v-if="entry && form.billable" class="ml-auto w-40">
        <UInput v-model="form.rate" inputmode="decimal" placeholder="No rate" class="w-full">
          <template #leading>
            <span class="text-muted">$</span>
          </template>
          <template #trailing>
            <span class="text-muted text-xs">/ h</span>
          </template>
        </UInput>
      </UFormField>
      <span v-if="entry && form.billable && minutes && parseDollars(form.rate)" class="text-sm text-muted">
        {{ formatCents(Math.round(minutes * parseDollars(form.rate)! / 60)) }}
      </span>
    </div>

    <UAlert v-if="error" color="error" variant="subtle" :title="error" />

    <div class="flex items-center gap-2">
      <template v-if="entry">
        <UButton v-if="!confirmDelete" color="error" variant="ghost" icon="i-lucide-trash-2" label="Delete" @click="confirmDelete = true" />
        <UButton v-else color="error" variant="soft" label="Yes, delete it" :loading="busy" @click="remove" />
      </template>
      <span class="flex-1" />
      <UButton color="neutral" variant="ghost" label="Cancel" @click="emit('cancel')" />
      <UButton type="submit" :label="entry ? 'Save changes' : 'Add time'" :loading="busy" />
    </div>
  </form>
</template>
