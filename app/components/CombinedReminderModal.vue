<script setup lang="ts">
import { formatCents } from '#shared/practice'

/** Sends each client one reminder that lists all of their chosen unpaid invoices, after showing who gets what. */
const props = defineProps<{ invoiceIds: string[] }>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ done: [] }>()

const { data: templates } = await useFetch('/api/email-templates', { key: 'email-templates' })
const options = computed(() => (templates.value ?? []).filter(t => t.kind === 'statement').map(t => ({ label: t.name, value: t.id })))

type Plan = { ready: boolean, from: string, plans: { key: string, clientId: string, clientName: string, to: string, cc: string, subject: string, body: string, invoices: { id: string, number: string | null, matterTitle: string, balanceCents: number }[], totalCents: number, problem: string | null }[] }
type Outcome = { sent: number, failed: number, skipped: number, results: { key: string, clientId: string, clientName: string, to: string, invoices: number, status: 'sent' | 'failed' | 'skipped', detail: string | null }[] }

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
    error.value = 'There is no combined reminder template yet. Add one in Settings, Email.'
    return
  }
  loading.value = true
  error.value = ''
  try {
    plan.value = await $fetch<Plan>('/api/reminders/preview', { method: 'POST', body: { templateId: templateId.value, invoiceIds: props.invoiceIds, today: today() } })
    if (!plan.value.plans.some(p => p.key === showing.value && !p.problem)) showing.value = plan.value.plans.find(p => !p.problem)?.key ?? null
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not prepare the reminders'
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
  showing.value = null
  load()
}, { immediate: true })

/** A client split into several emails (a matter with its own recipients) shows which matters each covers. */
const split = computed(() => {
  const seen = new Map<string, number>()
  for (const p of plan.value?.plans ?? []) seen.set(p.clientId, (seen.get(p.clientId) ?? 0) + 1)
  return new Set([...seen].filter(([, n]) => n > 1).map(([id]) => id))
})
const matters = (p: { invoices: { matterTitle: string }[] }) => [...new Set(p.invoices.map(i => i.matterTitle))].join(', ')
const sendable = computed(() => plan.value?.plans.filter(p => !p.problem) ?? [])
const sample = computed(() => plan.value?.plans.find(p => p.key === showing.value) ?? null)

async function send() {
  sending.value = true
  error.value = ''
  try {
    outcome.value = await $fetch<Outcome>('/api/reminders/send', { method: 'POST', body: { templateId: templateId.value, invoiceIds: props.invoiceIds, today: today() } })
    emit('done')
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'The reminders were not sent'
  }
  finally {
    sending.value = false
  }
}
const count = (n: number) => `${n} ${n === 1 ? 'invoice' : 'invoices'}`
const STATUS = { sent: { color: 'success', label: 'Sent' }, failed: { color: 'error', label: 'Failed' }, skipped: { color: 'neutral', label: 'Skipped' } } as const
</script>

<template>
  <UModal v-model:open="open" title="Send combined reminders" description="Each client gets one email listing their unpaid invoices, with every invoice attached. A matter with its own recipients gets its own email." :dismissible="!sending" :ui="{ content: 'sm:max-w-3xl' }">
    <template #body>
      <div v-if="outcome" class="space-y-4">
        <p class="font-medium">
          {{ outcome.sent }} sent<span v-if="outcome.failed">, {{ outcome.failed }} failed</span><span v-if="outcome.skipped">, {{ outcome.skipped }} skipped</span>.
        </p>
        <ul class="divide-y divide-default rounded-lg border border-default text-sm max-h-96 overflow-y-auto">
          <li v-for="r in outcome.results" :key="r.key" class="flex items-center gap-3 px-3 py-2">
            <span class="flex-1 min-w-0">
              <span class="block truncate">{{ r.clientName }} <span class="text-muted">· {{ count(r.invoices) }}</span></span>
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
            <li v-for="p in plan.plans" :key="p.key">
              <button
                type="button"
                class="w-full text-left flex items-center gap-3 px-3 py-2"
                :class="[p.problem ? 'opacity-60 cursor-default' : 'hover:bg-elevated/50', showing === p.key ? 'bg-elevated/60' : '']"
                :disabled="!!p.problem"
                @click="showing = p.key"
              >
                <span class="flex-1 min-w-0">
                  <span class="block truncate">{{ p.clientName }}<span v-if="split.has(p.clientId)" class="text-muted"> · {{ matters(p) }}</span></span>
                  <span class="block text-xs truncate" :class="p.problem ? 'text-warning' : 'text-muted'">{{ p.problem ? `Will be skipped: ${p.problem}` : p.cc ? `${p.to} · Cc ${p.cc}` : p.to }}</span>
                </span>
                <span v-if="!p.problem" class="text-xs text-muted whitespace-nowrap">{{ count(p.invoices.length) }}</span>
                <span v-if="!p.problem" class="tabular-nums whitespace-nowrap">{{ formatCents(p.totalCents) }}</span>
                <UIcon v-if="!p.problem" name="i-lucide-eye" class="size-4 text-muted" />
              </button>
            </li>
          </ul>

          <div v-if="sample" class="rounded-lg border border-default bg-elevated/30 p-3 text-sm space-y-2">
            <p class="text-xs text-muted">
              Preview for {{ sample.clientName }}, with {{ sample.invoices.map(i => `invoice ${i.number}`).join(', ') }} attached
            </p>
            <p class="font-medium">
              {{ sample.subject }}
            </p>
            <p class="whitespace-pre-line max-h-56 overflow-y-auto">
              {{ sample.body }}
            </p>
          </div>
        </template>

        <div class="flex items-center justify-end gap-2">
          <span v-if="sending" class="text-sm text-muted mr-auto">Sending one at a time. Keep this window open.</span>
          <UButton color="neutral" variant="ghost" label="Cancel" :disabled="sending" @click="open = false" />
          <UButton
            icon="i-lucide-send"
            :label="`Send ${sendable.length} ${sendable.length === 1 ? 'reminder' : 'reminders'}`"
            :loading="sending"
            :disabled="loading || !sendable.length"
            @click="send"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>
