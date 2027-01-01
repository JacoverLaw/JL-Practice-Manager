<script setup lang="ts">
import { PRACTICE_AREAS } from '#shared/practice'

/** The detail and billing fields shared by the new-matter flow and the edit dialog. */
export interface MatterForm {
  title: string
  statusId: string
  practiceArea: string | undefined
  description: string
  clientReference: string
  billingMode: 'hourly' | 'flat_fee' | 'mixed'
  hourlyRate: string
  flatFee: string
  openedOn: string
  tagIds: string[]
}

const form = defineModel<MatterForm>({ required: true })
const props = defineProps<{
  clientId?: string
  statuses: { id: string, name: string }[]
  tags: { id: string, name: string, color: string }[]
}>()

const BILLING = [
  { label: 'Hourly', value: 'hourly', description: 'Time is billed at the matter rate.' },
  { label: 'Flat fee', value: 'flat_fee', description: 'One agreed fee for the work.' },
  { label: 'Mixed', value: 'mixed', description: 'A flat fee, plus hourly work beyond it.' }
]
const { help: rateHelp, placeholder: ratePlaceholder } = useFollowedRate(() => props.clientId)
</script>

<template>
  <div class="space-y-4">
    <UFormField label="Title" required>
      <UInput v-model="form.title" placeholder="e.g. HALCYON word mark, Classes 9 and 42" class="w-full" />
    </UFormField>

    <div class="grid sm:grid-cols-3 gap-3">
      <UFormField label="Practice area">
        <USelectMenu v-model="form.practiceArea" :items="(PRACTICE_AREAS as readonly string[] as string[])" placeholder="Choose" clear class="w-full" />
      </UFormField>
      <UFormField label="Status">
        <USelect v-model="form.statusId" :items="statuses.map(s => ({ label: s.name, value: s.id }))" class="w-full" />
      </UFormField>
      <UFormField label="Opened">
        <UInput v-model="form.openedOn" type="date" class="w-full" />
      </UFormField>
    </div>

    <UFormField label="Tags">
      <TagPicker v-model="form.tagIds" :tags="tags" />
    </UFormField>

    <UFormField label="Description">
      <UTextarea v-model="form.description" :rows="2" autoresize class="w-full" />
    </UFormField>

    <UFormField label="Client reference" hint="Optional" help="The client's own file or purchase order number for this work.">
      <UInput v-model="form.clientReference" class="w-full sm:max-w-xs" />
    </UFormField>

    <UFormField label="Billing">
      <URadioGroup v-model="form.billingMode" :items="BILLING" orientation="horizontal" variant="card" class="w-full" :ui="{ fieldset: 'grid sm:grid-cols-3 gap-2', item: 'w-full' }" />
    </UFormField>
    <div class="grid sm:grid-cols-2 gap-3">
      <UFormField v-if="form.billingMode !== 'flat_fee'" label="Hourly rate" hint="Per hour" :help="rateHelp">
        <UInput v-model="form.hourlyRate" inputmode="decimal" :placeholder="ratePlaceholder" class="w-full">
          <template #leading>
            <span class="text-muted">$</span>
          </template>
        </UInput>
      </UFormField>
      <UFormField v-if="form.billingMode !== 'hourly'" label="Flat fee">
        <UInput v-model="form.flatFee" inputmode="decimal" placeholder="0.00" class="w-full">
          <template #leading>
            <span class="text-muted">$</span>
          </template>
        </UInput>
      </UFormField>
    </div>
  </div>
</template>
