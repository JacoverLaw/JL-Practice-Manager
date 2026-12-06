<script setup lang="ts">
import { EMAIL_KINDS, type EmailKind } from '#shared/invoiceSettings'

/** Looks over and sends one email about one invoice. */
const props = defineProps<{ invoiceId: string, kind: EmailKind }>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ sent: [] }>()

const toast = useToast()
const { data: templates } = await useFetch('/api/email-templates', { key: 'email-templates' })
const options = computed(() => (templates.value ?? []).filter(t => t.kind === props.kind).map(t => ({ label: t.name, value: t.id })))

const form = reactive({ templateId: undefined as string | undefined, to: '', cc: '', subject: '', body: '', attachPdf: true })
const info = ref<{ ready: boolean, from: string, blocker: string | null, attachment: string, payLinkNote: string | null, recipientSource: string, clientId: string, matterId: string } | null>(null)
const loading = ref(false)
const sending = ref(false)
const error = ref('')

async function load(templateId?: string) {
  loading.value = true
  error.value = ''
  try {
    const d = await $fetch(`/api/invoice-email/${props.invoiceId}`, { query: { kind: props.kind, templateId, today: today() } })
    info.value = { ready: d.ready, from: d.from, blocker: d.blocker, attachment: d.attachment, payLinkNote: d.payLinkNote ?? null, recipientSource: d.recipientSource, clientId: d.clientId, matterId: d.matterId }
    // Keep an address the user already typed when only the template changes.
    Object.assign(form, { templateId: d.templateId ?? undefined, subject: d.subject, body: d.body, ...(templateId ? {} : { to: d.to, cc: d.cc }) })
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not prepare the email'
  }
  finally {
    loading.value = false
  }
}
watch([open, () => props.kind], ([isOpen]) => {
  if (isOpen) load()
}, { immediate: true })

async function send() {
  sending.value = true
  error.value = ''
  try {
    await $fetch(`/api/invoices/${props.invoiceId}/email`, { method: 'POST', body: { kind: props.kind, ...form, today: today() } })
    toast.add({ title: `Sent to ${form.to}`, color: 'success' })
    open.value = false
    emit('sent')
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'The email was not sent'
    emit('sent')
  }
  finally {
    sending.value = false
  }
}
// Says where the addresses came from, and where to change them for next time.
const recipientNote = computed(() => {
  const i = info.value
  if (!i) return null
  if (i.recipientSource === 'matter') return { text: "From this matter's invoice recipients.", label: "Change this matter's recipients", to: `/matters/${i.matterId}?tab=invoices` }
  if (i.recipientSource === 'client') return { text: "From the client's invoice recipients.", label: "Change the client's recipients", to: `/contacts/${i.clientId}` }
  return { text: "From the client's email address.", label: 'Choose several recipients for this client', to: `/contacts/${i.clientId}` }
})
const title = computed(() => ({ invoice: 'Email this invoice', reminder: 'Send a reminder', receipt: 'Email a payment receipt' })[props.kind])
const kindHint = computed(() => EMAIL_KINDS.find(k => k.value === props.kind)?.hint)
</script>

<template>
  <UModal v-model:open="open" :title="title" :description="kindHint" :ui="{ content: 'sm:max-w-2xl' }">
    <template #body>
      <UAlert
        v-if="info && !info.ready"
        color="warning"
        variant="subtle"
        icon="i-lucide-mail-warning"
        title="Email is not set up yet"
        description="Add your sending account first. It takes a couple of minutes."
        :actions="[{ label: 'Open email settings', to: '/settings/email' }]"
      />
      <UAlert v-else-if="info?.blocker" color="warning" variant="subtle" :title="info.blocker" />
      <form v-else class="space-y-4" @submit.prevent="send">
        <UAlert v-if="info?.payLinkNote" color="warning" variant="subtle" icon="i-lucide-credit-card" :title="info.payLinkNote" />
        <div class="grid sm:grid-cols-2 gap-4">
          <UFormField label="Template">
            <USelect v-model="form.templateId" :items="options" class="w-full" :disabled="loading" @update:model-value="v => load(v as string)" />
          </UFormField>
          <UFormField label="From">
            <UInput :model-value="info?.from" disabled class="w-full" />
          </UFormField>
        </div>
        <UFormField label="To" :hint="form.to ? 'Separate several with commas' : undefined" :help="recipientNote?.text" :error="!loading && !form.to ? 'This client has no email address on file. Type one here.' : undefined">
          <UInput v-model="form.to" class="w-full" />
        </UFormField>
        <UFormField label="Cc" hint="Optional">
          <UInput v-model="form.cc" class="w-full" />
        </UFormField>
        <p v-if="recipientNote" class="-mt-2 text-xs text-muted">
          Changes here are for this email only.
          <ULink :to="recipientNote.to" class="text-primary" @click="open = false">{{ recipientNote.label }}</ULink>
        </p>
        <UFormField label="Subject">
          <UInput v-model="form.subject" class="w-full" />
        </UFormField>
        <UFormField label="Message">
          <UTextarea v-model="form.body" :rows="11" class="w-full" />
        </UFormField>
        <div class="flex items-center gap-2 text-sm">
          <USwitch v-model="form.attachPdf" />
          <UIcon name="i-lucide-paperclip" class="size-4 text-muted" />
          <span :class="form.attachPdf ? '' : 'line-through text-muted'">{{ info?.attachment }}</span>
          <UButton size="xs" color="neutral" variant="link" label="View" :to="`/api/invoices/${invoiceId}/pdf`" target="_blank" external />
        </div>
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <div class="flex justify-end gap-2">
          <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
          <UButton type="submit" icon="i-lucide-send" label="Send" :loading="sending" :disabled="loading || !form.to.trim() || !form.subject.trim() || !form.body.trim()" />
        </div>
      </form>
    </template>
  </UModal>
</template>
