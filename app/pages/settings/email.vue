<script setup lang="ts">
import { TEMPLATE_KINDS, MERGE_FIELDS, unknownFields, type TemplateKind, type EmailSettings } from '#shared/invoiceSettings'

definePageMeta({ area: 'settings' })

const toast = useToast()
const { user } = useUserSession()
const { data, refresh } = await useFetch('/api/settings/email')
const { data: templates, refresh: refreshTemplates } = await useFetch('/api/email-templates')

const firstIssue = (e: any, fallback: string) => e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || fallback

// ── Sending account ──────────────────────────────────────────────────────
const form = reactive<EmailSettings>({ ...data.value!.settings })
const password = ref('')
const busy = ref(false)
const error = ref('')

const SECURITY = [
  { label: 'STARTTLS (port 587)', value: 'starttls' },
  { label: 'SSL/TLS (port 465)', value: 'tls' },
  { label: 'None', value: 'none' }
]
function useGmail() {
  Object.assign(form, { host: 'smtp.gmail.com', port: 587, security: 'starttls' })
  if (!form.username) form.username = form.fromAddress || user.value?.email || ''
  if (!form.fromAddress) form.fromAddress = form.username
}
watch(() => form.security, (s) => {
  if (s === 'tls' && form.port === 587) form.port = 465
  if (s === 'starttls' && form.port === 465) form.port = 587
})

async function save() {
  busy.value = true
  error.value = ''
  try {
    await $fetch('/api/settings/email', { method: 'PUT', body: { settings: form, ...(password.value ? { password: password.value } : {}) } })
    password.value = ''
    await refresh()
    toast.add({ title: 'Email settings saved', color: 'success' })
  }
  catch (e: any) {
    error.value = firstIssue(e, 'Could not save')
  }
  finally {
    busy.value = false
  }
}

const testTo = ref(data.value!.settings.fromAddress || user.value?.email || '')
const testing = ref(false)
async function sendTest() {
  testing.value = true
  try {
    await $fetch('/api/settings/email/test', { method: 'POST', body: { to: testTo.value } })
    toast.add({ title: `Test sent to ${testTo.value}`, description: 'Check that inbox. It can take a minute.', color: 'success' })
  }
  catch (e: any) {
    toast.add({ title: 'The test did not send', description: firstIssue(e, 'Check the settings and try again.'), color: 'error' })
  }
  finally {
    testing.value = false
  }
}

// ── Templates ────────────────────────────────────────────────────────────
type Template = NonNullable<typeof templates.value>[number]
const byKind = computed(() => TEMPLATE_KINDS.map(k => ({ ...k, items: (templates.value ?? []).filter(t => t.kind === k.value) })))

const editing = ref<{ id: string | null } | null>(null)
const draft = reactive({ kind: 'invoice' as TemplateKind, name: '', subject: '', body: '', isDefault: false })
const bodyBox = ref<{ textareaRef?: HTMLTextAreaElement } | null>(null)
function openTemplate(t: Template | null, kind: TemplateKind = 'invoice') {
  editing.value = { id: t?.id ?? null }
  Object.assign(draft, t
    ? { kind: t.kind as TemplateKind, name: t.name, subject: t.subject, body: t.body, isDefault: t.isDefault }
    : { kind, name: '', subject: '', body: '', isDefault: false })
}
function insertField(key: string) {
  const el = bodyBox.value?.textareaRef
  const token = `{{${key}}}`
  if (!el) {
    draft.body += token
    return
  }
  const [a, b] = [el.selectionStart ?? draft.body.length, el.selectionEnd ?? draft.body.length]
  draft.body = draft.body.slice(0, a) + token + draft.body.slice(b)
  nextTick(() => {
    el.focus()
    el.setSelectionRange(a + token.length, a + token.length)
  })
}
const unknown = computed(() => unknownFields(`${draft.subject}\n${draft.body}`))

const savingTemplate = ref(false)
async function saveTemplate() {
  savingTemplate.value = true
  try {
    const id = editing.value?.id
    await $fetch(id ? `/api/email-templates/${id}` : '/api/email-templates', { method: id ? 'PATCH' : 'POST', body: draft })
    editing.value = null
    await refreshTemplates()
    toast.add({ title: 'Template saved', color: 'success' })
  }
  catch (e: any) {
    toast.add({ title: firstIssue(e, 'Could not save the template'), color: 'error' })
  }
  finally {
    savingTemplate.value = false
  }
}
const confirmDelete = ref(false)
watch(editing, () => confirmDelete.value = false)
async function deleteTemplate() {
  const id = editing.value?.id
  if (!id) return
  await $fetch(`/api/email-templates/${id}`, { method: 'DELETE' })
  editing.value = null
  await refreshTemplates()
  toast.add({ title: 'Template deleted', color: 'success' })
}
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <UDashboardNavbar title="Email" />
    </template>
    <template #body>
      <div class="grid gap-6 xl:grid-cols-2 items-start">
        <UCard>
          <template #header>
            <div class="flex items-center justify-between gap-3">
              <div>
                <h2 class="font-semibold">
                  Sending account
                </h2>
                <p class="text-sm text-muted">
                  Invoices and reminders go out through your own mailbox, so they come from you and replies come back to you.
                </p>
              </div>
              <UBadge v-if="data!.ready" color="success" variant="subtle" label="Set up" />
              <UBadge v-else color="neutral" variant="subtle" label="Not set up" />
            </div>
          </template>

          <form class="space-y-4" @submit.prevent="save">
            <UAlert color="info" variant="subtle" icon="i-lucide-info" title="Using Google Workspace or Gmail?">
              <template #description>
                <p>
                  Press the button to fill in Google's server, then use an app password, not your normal password. Create one at
                  <span class="font-mono text-xs">myaccount.google.com/apppasswords</span> (2-Step Verification must be on).
                </p>
                <UButton class="mt-2" size="xs" color="neutral" variant="outline" label="Fill in Google's settings" @click="useGmail" />
              </template>
            </UAlert>

            <div class="grid sm:grid-cols-2 gap-4">
              <UFormField label="From name">
                <UInput v-model="form.fromName" class="w-full" placeholder="Jacover Law" />
              </UFormField>
              <UFormField label="From address">
                <UInput v-model="form.fromAddress" type="email" class="w-full" />
              </UFormField>
              <UFormField label="Replies go to" hint="Optional">
                <UInput v-model="form.replyTo" type="email" class="w-full" placeholder="Same as From" />
              </UFormField>
              <div class="flex items-end pb-1.5">
                <USwitch v-model="form.bccSelf" label="Send me a hidden copy of each email" />
              </div>
            </div>

            <div class="grid sm:grid-cols-6 gap-4">
              <UFormField label="Mail server" class="sm:col-span-3">
                <UInput v-model="form.host" class="w-full font-mono" placeholder="smtp.gmail.com" spellcheck="false" />
              </UFormField>
              <UFormField label="Security" class="sm:col-span-2">
                <USelect v-model="form.security" :items="SECURITY" class="w-full" />
              </UFormField>
              <UFormField label="Port">
                <UInput v-model.number="form.port" type="number" class="w-full" />
              </UFormField>
              <UFormField label="Username" class="sm:col-span-3">
                <UInput v-model="form.username" class="w-full" autocomplete="off" spellcheck="false" />
              </UFormField>
              <UFormField label="Password" class="sm:col-span-3" :hint="data!.hasPassword ? 'Saved. Leave blank to keep it.' : undefined">
                <UInput v-model="password" type="password" class="w-full" autocomplete="new-password" :placeholder="data!.hasPassword ? '••••••••' : ''" />
              </UFormField>
            </div>
            <p class="text-xs text-muted">
              The password is stored encrypted and is never shown again.
            </p>

            <UAlert v-if="error" color="error" variant="subtle" :title="error" />
            <UButton type="submit" label="Save" :loading="busy" />
          </form>

          <template v-if="data!.ready" #footer>
            <form class="flex flex-wrap items-end gap-2" @submit.prevent="sendTest">
              <UFormField label="Send a test to" class="flex-1 min-w-56">
                <UInput v-model="testTo" type="email" class="w-full" />
              </UFormField>
              <UButton type="submit" color="neutral" variant="outline" icon="i-lucide-send" label="Send test" :loading="testing" :disabled="!testTo" />
            </form>
          </template>
        </UCard>

        <UCard :ui="{ body: 'p-0 sm:p-0' }">
          <template #header>
            <h2 class="font-semibold">
              Templates
            </h2>
            <p class="text-sm text-muted">
              The wording for each kind of email. You can still change any message before it is sent.
            </p>
          </template>
          <div v-for="k in byKind" :key="k.value" class="border-b border-default last:border-b-0">
            <div class="flex items-center gap-3 px-4 pt-3 pb-1">
              <div class="flex-1">
                <h3 class="font-medium text-sm">
                  {{ k.label }}
                </h3>
                <p class="text-xs text-muted">
                  {{ k.hint }}
                </p>
              </div>
              <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-plus" label="Add" @click="openTemplate(null, k.value)" />
            </div>
            <ul class="pb-2">
              <li v-for="t in k.items" :key="t.id">
                <button type="button" class="w-full text-left px-4 py-2 hover:bg-elevated/50 flex items-center gap-3" @click="openTemplate(t)">
                  <span class="flex-1 min-w-0">
                    <span class="block text-sm font-medium text-highlighted truncate">{{ t.name }}</span>
                    <span class="block text-xs text-muted truncate">{{ t.subject }}</span>
                  </span>
                  <UBadge v-if="t.isDefault" color="primary" variant="subtle" size="sm" label="Default" />
                  <UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
                </button>
              </li>
              <li v-if="!k.items.length" class="px-4 py-2 text-sm text-muted">
                No template yet.
              </li>
            </ul>
          </div>
        </UCard>
      </div>

      <UModal :open="!!editing" :title="editing?.id ? 'Edit template' : 'New template'" :ui="{ content: 'sm:max-w-3xl' }" @update:open="v => { if (!v) editing = null }">
        <template #body>
          <form class="space-y-4" @submit.prevent="saveTemplate">
            <div class="grid sm:grid-cols-3 gap-4">
              <UFormField label="Used for">
                <USelect v-model="draft.kind" :items="TEMPLATE_KINDS.map(k => ({ label: k.label, value: k.value }))" class="w-full" />
              </UFormField>
              <UFormField label="Name" class="sm:col-span-2" hint="Only you see this">
                <UInput v-model="draft.name" class="w-full" placeholder="Second notice" />
              </UFormField>
            </div>
            <UFormField label="Subject">
              <UInput v-model="draft.subject" class="w-full" />
            </UFormField>
            <UFormField label="Message">
              <UTextarea ref="bodyBox" v-model="draft.body" :rows="12" class="w-full" />
            </UFormField>
            <div>
              <p class="text-xs text-muted mb-1.5">
                Press one to drop it into the message. It is replaced with the real value for each invoice.
              </p>
              <div class="flex flex-wrap gap-1.5">
                <UButton
                  v-for="f in MERGE_FIELDS"
                  :key="f.key"
                  size="xs"
                  color="neutral"
                  variant="soft"
                  class="font-mono"
                  :label="`{{${f.key}}}`"
                  :title="f.label"
                  @click="insertField(f.key)"
                />
              </div>
            </div>
            <UAlert
              v-if="unknown.length"
              color="warning"
              variant="subtle"
              :title="`Not recognised, so it would be sent as typed: ${unknown.map(u => `{{${u}}}`).join(', ')}`"
            />
            <USwitch v-model="draft.isDefault" label="Use this one first for this kind of email" />
            <div class="flex items-center gap-2">
              <template v-if="editing?.id">
                <UButton v-if="!confirmDelete" color="error" variant="ghost" label="Delete" @click="confirmDelete = true" />
                <UButton v-else color="error" variant="soft" label="Yes, delete it" @click="deleteTemplate" />
              </template>
              <span class="flex-1" />
              <UButton color="neutral" variant="ghost" label="Cancel" @click="editing = null" />
              <UButton type="submit" label="Save template" :loading="savingTemplate" />
            </div>
          </form>
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
