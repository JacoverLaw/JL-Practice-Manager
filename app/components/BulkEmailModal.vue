<script setup lang="ts">
import type { EmailKind } from '#shared/invoiceSettings'

/** Sends the same kind of email for many invoices at once, after showing who gets what. */
const props = defineProps<{ invoiceIds: string[], kind: EmailKind }>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ done: [] }>()

const { data: templates } = await useFetch('/api/email-templates', { key: 'email-templates' })
const options = computed(() => (templates.value ?? []).filter(t => t.kind === props.kind).map(t => ({ label: t.name, value: t.id })))

type Plan = { ready: boolean, from: string, rows: { invoiceId: string, number: string | null, clientName: string, matterTitle: string, to: string, cc: string, subject: string, body: string, problem: string | null }[] }
type Outcome = { sent: number, failed: number, skipped: number, results: { invoiceId: string, number: string | null, clientName: string, to: string, status: 'sent' | 'failed' | 'skipped', detail: string | null }[] }

const templateId = ref<string>()
const plan = ref<Plan | null>(null)
const outcome = ref<Outcome | null>(null)
const showing = ref<string | null>(null)
const loading = ref(false)
const sending = ref(false)
const error = ref('')

async function load() {
  if (!templateId.value) templateId.value = options.value[0]?.value
  if (!templateId.value) {
    error.value = 'There is no template for this kind of email yet. Add one in Settings, Email.'
    return
  }
  loading.value = true
  error.value = ''
  try {
    plan.value = await $fetch<Plan>('/api/bulk-email/preview', { method: 'POST', body: { kind: props.kind, templateId: templateId.value, invoiceIds: props.invoiceIds, today: today() } })
    showing.value = plan.value.rows.find(r => !r.problem)?.invoiceId ?? null
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not prepare the emails'
  }
  finally {
    loading.value = false
  }
}
watch(open, (isOpen) => {
  if (!isOpen) return
  plan.value = null
  outcome.value = null
  templateId.value = undefined
  load()
}, { immediate: true })

const sendable = computed(() => plan.value?.rows.filter(r => !r.problem) ?? [])
const sample = computed(() => plan.value?.rows.find(r => r.invoiceId === showing.value) ?? null)

async function send() {
  sending.value = true
  error.value = ''
  try {
    outcome.value = await $fetch<Outcome>('/api/bulk-email', { method: 'POST', body: { kind: props.kind, templateId: templateId.value, invoiceIds: props.invoiceIds, today: today() } })
    emit('done')
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'The emails were not sent'
  }
  finally {
    sending.value = false
  }
}
const noun = computed(() => ({ invoice: 'invoice', reminder: 'reminder', receipt: 'receipt' })[props.kind])
const STATUS = { sent: { color: 'success', label: 'Sent' }, failed: { color: 'error', label: 'Failed' }, skipped: { color: 'neutral', label: 'Skipped' } } as const
</script>

<template>
  <UModal v-model:open="open" :title="kind === 'reminder' ? 'Send reminders' : kind === 'receipt' ? 'Email receipts' : 'Email invoices'" :dismissible="!sending" :ui="{ content: 'sm:max-w-3xl' }">
    <template #body>
      <!-- After sending: what happened to each one -->
      <div v-if="outcome" class="space-y-4">
        <p class="font-medium">
          {{ outcome.sent }} sent<span v-if="outcome.failed">, {{ outcome.failed }} failed</span><span v-if="outcome.skipped">, {{ outcome.skipped }} skipped</span>.
        </p>
        <ul class="divide-y divide-default rounded-lg border border-default text-sm max-h-96 overflow-y-auto">
          <li v-for="r in outcome.results" :key="r.invoiceId" class="flex items-center gap-3 px-3 py-2">
            <span class="tabular-nums w-14 shrink-0">{{ r.number }}</span>
            <span class="flex-1 min-w-0">
              <span class="block truncate">{{ r.clientName }}</span>
              <span class="block text-xs text-muted truncate">{{ r.detail || r.to }}</span>
            </span>
            <UBadge :color="STATUS[r.status].color" variant="subtle" :label="STATUS[r.status].label" />
          </li>
        </ul>
        <div class="flex justify-end">
          <UButton label="Done" @click="open = false" />
        </div>
      </div>

      <UAlert
        v-else-if="plan && !plan.ready"
        color="warning"
        variant="subtle"
        icon="i-lucide-mail-warning"
        title="Email is not set up yet"
        description="Add your sending account first. It takes a couple of minutes."
        :actions="[{ label: 'Open email settings', to: '/settings/email' }]"
      />

      <div v-else class="space-y-4">
        <UFormField label="Template" class="max-w-xs">
          <USelect v-model="templateId" :items="options" class="w-full" :disabled="loading || sending" @update:model-value="load" />
        </UFormField>
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />

        <template v-if="plan">
          <ul class="divide-y divide-default rounded-lg border border-default text-sm max-h-56 overflow-y-auto">
            <li v-for="r in plan.rows" :key="r.invoiceId">
              <button
                type="button"
                class="w-full text-left flex items-center gap-3 px-3 py-2"
                :class="[r.problem ? 'opacity-60 cursor-default' : 'hover:bg-elevated/50', showing === r.invoiceId ? 'bg-elevated/60' : '']"
                :disabled="!!r.problem"
                @click="showing = r.invoiceId"
              >
                <span class="tabular-nums w-14 shrink-0">{{ r.number }}</span>
                <span class="flex-1 min-w-0">
                  <span class="block truncate">{{ r.clientName }}</span>
                  <span class="block text-xs truncate" :class="r.problem ? 'text-warning' : 'text-muted'">{{ r.problem ? `Will be skipped: ${r.problem}` : r.cc ? `${r.to} · Cc ${r.cc}` : r.to }}</span>
                </span>
                <UIcon v-if="!r.problem" name="i-lucide-eye" class="size-4 text-muted" />
              </button>
            </li>
          </ul>

          <div v-if="sample" class="rounded-lg border border-default bg-elevated/30 p-3 text-sm space-y-2">
            <p class="text-xs text-muted">
              Preview for invoice {{ sample.number }}. Each email has its own invoice attached as a PDF.
            </p>
            <p class="font-medium">
              {{ sample.subject }}
            </p>
            <p class="whitespace-pre-line max-h-48 overflow-y-auto">
              {{ sample.body }}
            </p>
          </div>
        </template>

        <div class="flex items-center justify-end gap-2">
          <span v-if="sending" class="text-sm text-muted mr-auto">Sending one at a time. Keep this window open.</span>
          <UButton color="neutral" variant="ghost" label="Cancel" :disabled="sending" @click="open = false" />
          <UButton
            icon="i-lucide-send"
            :label="`Send ${sendable.length} ${noun}${sendable.length === 1 ? '' : 's'}`"
            :loading="sending"
            :disabled="loading || !sendable.length"
            @click="send"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>
