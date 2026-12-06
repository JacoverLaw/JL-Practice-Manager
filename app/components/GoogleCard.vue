<script setup lang="ts">
/** Gmail and Calendar: read-only access used when drafting time entries. */
const route = useRoute()
const toast = useToast()
const { data, refresh } = await useFetch('/api/integrations/google')

const form = reactive({ clientId: '', clientSecret: '' })
const editingKeys = ref(false)
const busy = ref(false)
const error = ref('')

const RESULTS: Record<string, { title: string, description?: string, color: 'success' | 'warning' | 'error' }> = {
  'connected': { title: 'Connected to Gmail, Calendar and Drive', color: 'success' },
  'declined': { title: 'Google access was declined, so nothing was connected', color: 'warning' },
  'partial': { title: 'Gmail and Calendar are both needed', description: 'Google lets you untick them. Connect again and leave them ticked.', color: 'warning' },
  'no-drive': { title: 'Connected to Gmail and Calendar, without Drive', description: 'Client folders need Drive. Connect again and leave Drive ticked to use them.', color: 'warning' },
  'mismatch': { title: 'The connection attempt could not be verified. Please try again.', color: 'error' },
  'no-refresh': { title: 'Google did not give a lasting connection', description: 'Remove the app at myaccount.google.com/permissions, then connect again.', color: 'error' },
  'failed': { title: 'Google did not accept the client ID and secret. Check them and try again.', color: 'error' }
}
onMounted(() => {
  const result = RESULTS[String(route.query.google ?? '')]
  if (result) {
    toast.add(result)
    navigateTo({ query: { i: 'google' } }, { replace: true })
  }
})

const redirectOrigin = computed(() => new URL(data.value!.redirectUri).origin)
const onRightAddress = computed(() => import.meta.client && window.location.origin === redirectOrigin.value)

async function saveKeys() {
  busy.value = true
  error.value = ''
  try {
    await $fetch('/api/integrations/google', { method: 'PUT', body: form })
    form.clientId = ''
    form.clientSecret = ''
    editingKeys.value = false
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: 'Client ID and secret saved', color: 'success' })
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save'
  }
  finally {
    busy.value = false
  }
}

// What to read, and whom to skip
const options = reactive({ gmail: true, calendar: true, skipText: '' })
watch(() => data.value?.options, (o) => {
  if (!o) return
  options.gmail = o.gmail
  options.calendar = o.calendar
  options.skipText = o.skip.join('\n')
}, { immediate: true })
async function saveOptions() {
  busy.value = true
  try {
    const skip = options.skipText.split(/[\n,;]+/).map(s => s.trim().toLowerCase()).filter(Boolean)
    await $fetch('/api/integrations/google/options', { method: 'PUT', body: { gmail: options.gmail, calendar: options.calendar, skip } })
    await refresh()
    toast.add({ title: 'Saved', color: 'success' })
  }
  catch (e: any) {
    toast.add({ title: e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save', color: 'error' })
  }
  finally {
    busy.value = false
  }
}

const confirmRemove = ref(false)
async function disconnect() {
  busy.value = true
  try {
    await $fetch('/api/integrations/google', { method: 'DELETE' })
    confirmRemove.value = false
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: 'Disconnected from Google', color: 'success' })
  }
  finally {
    busy.value = false
  }
}
const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
</script>

<template>
  <UCard class="max-w-2xl">
    <template #header>
      <div class="flex items-center justify-between gap-3">
        <div>
          <h2 class="font-semibold">
            Gmail and Calendar
          </h2>
          <p class="text-sm text-muted">
            Drafts time entries from the email you sent and the meetings you had. Read only, and only when you press
            Capture time on the Time page. Subjects and addresses are kept; email bodies are not.
          </p>
        </div>
        <UBadge v-if="data!.connected" color="success" variant="subtle" label="Connected" />
        <UBadge v-else-if="data!.configured" color="warning" variant="subtle" label="Not connected" />
        <UBadge v-else color="neutral" variant="subtle" label="Not set up" />
      </div>
    </template>

    <div class="space-y-5">
      <!-- Step 1: OAuth client -->
      <div>
        <div class="flex items-center gap-2 mb-2">
          <UIcon :name="data!.configured ? 'i-lucide-circle-check' : 'i-lucide-circle'" :class="data!.configured ? 'text-success' : 'text-muted'" class="size-4" />
          <h3 class="font-medium">
            1. Google client ID and secret
          </h3>
        </div>
        <div v-if="data!.configured && !editingKeys" class="flex items-center gap-3 ml-6">
          <span class="text-sm text-muted flex-1">Saved and encrypted. The secret is never shown again.</span>
          <UButton color="neutral" variant="outline" size="xs" label="Replace" @click="editingKeys = true" />
        </div>
        <form v-else class="space-y-3 ml-6" @submit.prevent="saveKeys">
          <ol class="text-sm text-muted list-decimal ml-4 space-y-1">
            <li>
              At <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noopener" class="text-primary hover:underline">console.cloud.google.com</a>,
              signed in as the firm's Google Workspace account, create a project (any name).
            </li>
            <li>Under APIs and services, Library, turn on the <span class="text-default">Gmail API</span>, the <span class="text-default">Google Calendar API</span> and the <span class="text-default">Google Drive API</span>.</li>
            <li>
              Under Google Auth Platform, get started: app name "JL Practice Manager", audience <span class="text-default">Internal</span>.
              Internal keeps the connection from lapsing every 7 days, and needs no review by Google.
            </li>
            <li>
              Under Clients, create a client of type <span class="text-default">Web application</span> with this
              Authorized redirect URI: <code class="font-mono text-xs break-all text-default">{{ data!.redirectUri }}</code>
            </li>
            <li>Paste the client ID and secret it shows here.</li>
          </ol>
          <UFormField label="Client ID">
            <UInput v-model="form.clientId" autocomplete="off" spellcheck="false" class="w-full font-mono" placeholder="….apps.googleusercontent.com" />
          </UFormField>
          <UFormField label="Client secret">
            <UInput v-model="form.clientSecret" type="password" autocomplete="off" class="w-full font-mono" />
          </UFormField>
          <UAlert v-if="error" color="error" variant="subtle" :title="error" />
          <div class="flex gap-2">
            <UButton type="submit" label="Save" :loading="busy" :disabled="!form.clientId || !form.clientSecret" />
            <UButton v-if="editingKeys" color="neutral" variant="ghost" label="Cancel" @click="editingKeys = false" />
          </div>
          <p v-if="data!.connected" class="text-xs text-muted">
            Saving new values disconnects the current connection.
          </p>
        </form>
      </div>

      <!-- Step 2: connect -->
      <div v-if="data!.configured">
        <div class="flex items-center gap-2 mb-2">
          <UIcon :name="data!.connected ? 'i-lucide-circle-check' : 'i-lucide-circle'" :class="data!.connected ? 'text-success' : 'text-muted'" class="size-4" />
          <h3 class="font-medium">
            2. Connect
          </h3>
        </div>
        <div v-if="data!.connected" class="ml-6 space-y-3">
          <p class="text-sm">
            Reading <span class="font-medium">{{ data!.accountLabel }}</span>
            <span v-if="data!.connectedAt" class="text-muted"> since {{ when.format(new Date(data!.connectedAt)) }}</span>.
          </p>
          <UAlert
            v-if="!data!.hasDrive"
            color="warning"
            variant="subtle"
            icon="i-lucide-folder-tree"
            title="Drive is not allowed yet"
            :description="onRightAddress ? 'Client and matter folders need Drive. Connect again and leave Drive ticked; time capture keeps working either way. If Google says the Drive API is off, turn it on in the Google Cloud project first.' : `Client and matter folders need Drive. On the Mini, open ${redirectOrigin}/settings/integrations?i=google and press Connect again there.`"
          />
          <div class="flex flex-wrap gap-2">
            <UButton v-if="!data!.hasDrive" icon="i-lucide-plug" label="Connect again" to="/api/google/connect" external :disabled="!onRightAddress" />
            <UButton color="neutral" variant="outline" icon="i-lucide-clock" label="Capture time" to="/time/capture" />
            <UButton v-if="!confirmRemove" color="error" variant="ghost" label="Disconnect" @click="confirmRemove = true" />
            <UButton v-else color="error" variant="soft" label="Yes, disconnect and forget the keys" :loading="busy" @click="disconnect" />
          </div>
        </div>
        <div v-else class="ml-6 space-y-3">
          <UAlert
            v-if="!onRightAddress"
            color="warning"
            variant="subtle"
            icon="i-lucide-monitor"
            title="Do this step on the Mac Mini"
            :description="`Google only sends you back to ${redirectOrigin}. On the Mini, open ${redirectOrigin}/settings/integrations?i=google, sign in, and press Connect there.`"
          />
          <p v-else class="text-sm text-muted">
            You will be sent to Google to allow reading Gmail and Calendar, and Drive for the client folders, then brought back here. Leave every box ticked.
          </p>
          <UButton icon="i-lucide-plug" label="Connect to Google" to="/api/google/connect" external :disabled="!onRightAddress" />
        </div>
      </div>

      <!-- Step 3: what to read -->
      <div v-if="data!.connected">
        <div class="flex items-center gap-2 mb-2">
          <UIcon name="i-lucide-sliders-horizontal" class="size-4 text-muted" />
          <h3 class="font-medium">
            What to read
          </h3>
        </div>
        <form class="ml-6 space-y-3" @submit.prevent="saveOptions">
          <USwitch v-model="options.gmail" label="Sent email" />
          <USwitch v-model="options.calendar" label="Calendar meetings" />
          <UFormField label="Never draft time from" help="One address or @domain per line, e.g. @altlegal.com for a vendor. Mail only to the firm's own domain is always skipped.">
            <UTextarea v-model="options.skipText" :rows="4" autoresize class="w-full font-mono text-sm" placeholder="@altlegal.com" />
          </UFormField>
          <UButton type="submit" color="neutral" variant="outline" label="Save" :loading="busy" />
        </form>
      </div>
    </div>
  </UCard>
</template>
