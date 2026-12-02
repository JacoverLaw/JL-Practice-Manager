<script setup lang="ts">
definePageMeta({ area: 'settings' })

const route = useRoute()
const toast = useToast()
const { data, refresh } = await useFetch('/api/integrations/clio')

const form = reactive({ clientId: '', clientSecret: '' })
const editingKeys = ref(false)
const busy = ref(false)
const error = ref('')

const RESULTS: Record<string, { title: string, color: 'success' | 'warning' | 'error' }> = {
  connected: { title: 'Connected to Clio', color: 'success' },
  declined: { title: 'Clio access was declined, so nothing was connected', color: 'warning' },
  mismatch: { title: 'The connection attempt could not be verified. Please try again.', color: 'error' },
  failed: { title: 'Clio did not accept the key and secret. Check them and try again.', color: 'error' }
}
onMounted(() => {
  const result = RESULTS[String(route.query.clio ?? '')]
  if (result) {
    toast.add(result)
    navigateTo({ query: {} }, { replace: true })
  }
})

// Clio returns the browser to one fixed address, so connecting only works from there.
const redirectOrigin = computed(() => new URL(data.value!.redirectUri).origin)
const onRightAddress = computed(() => import.meta.client && window.location.origin === redirectOrigin.value)

async function saveKeys() {
  busy.value = true
  error.value = ''
  try {
    await $fetch('/api/integrations/clio', { method: 'PUT', body: form })
    form.clientId = ''
    form.clientSecret = ''
    editingKeys.value = false
    await refresh()
    toast.add({ title: 'Key and secret saved', color: 'success' })
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save'
  }
  finally {
    busy.value = false
  }
}

async function test() {
  busy.value = true
  try {
    const me = await $fetch('/api/clio/test', { method: 'POST' })
    toast.add({ title: `Clio answered${me.name ? ` as ${me.name}` : ''}`, color: 'success' })
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Clio did not answer', color: 'error' })
    await refresh()
  }
  finally {
    busy.value = false
  }
}

const confirmRemove = ref(false)
async function disconnect() {
  busy.value = true
  try {
    await $fetch('/api/integrations/clio', { method: 'DELETE' })
    confirmRemove.value = false
    await refresh()
    toast.add({ title: 'Disconnected from Clio', color: 'success' })
  }
  finally {
    busy.value = false
  }
}
const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Integrations" />
    </template>
    <template #body>
      <PlaidCard class="mb-6 shrink-0" />
      <ConfidoCard class="mb-6 shrink-0" />
      <BillComCard class="mb-6 shrink-0" />

      <UCard class="max-w-2xl shrink-0">
        <template #header>
          <div class="flex items-center justify-between gap-3">
            <div>
              <h2 class="font-semibold">
                Clio
              </h2>
              <p class="text-sm text-muted">
                Read-only access to copy your contacts, matters, time, bills and trust records out of Clio.
              </p>
            </div>
            <UBadge v-if="data!.connected" color="success" variant="subtle" label="Connected" />
            <UBadge v-else-if="data!.configured" color="warning" variant="subtle" label="Not connected" />
            <UBadge v-else color="neutral" variant="subtle" label="Not set up" />
          </div>
        </template>

        <div class="space-y-5">
          <!-- Step 1: key and secret -->
          <div>
            <div class="flex items-center gap-2 mb-2">
              <UIcon :name="data!.configured ? 'i-lucide-circle-check' : 'i-lucide-circle'" :class="data!.configured ? 'text-success' : 'text-muted'" class="size-4" />
              <h3 class="font-medium">
                1. App key and secret
              </h3>
            </div>
            <div v-if="data!.configured && !editingKeys" class="flex items-center gap-3 ml-6">
              <span class="text-sm text-muted flex-1">Saved and encrypted. They are never shown again.</span>
              <UButton color="neutral" variant="outline" size="xs" label="Replace" @click="editingKeys = true" />
            </div>
            <form v-else class="space-y-3 ml-6" @submit.prevent="saveKeys">
              <p class="text-sm text-muted">
                From your app in the Clio Developer Portal. The app's Redirect URI must be exactly
                <code class="font-mono text-xs break-all">{{ data!.redirectUri }}</code>
              </p>
              <UFormField label="App key">
                <UInput v-model="form.clientId" autocomplete="off" spellcheck="false" class="w-full font-mono" />
              </UFormField>
              <UFormField label="App secret">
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
                Signed in to Clio as <span class="font-medium">{{ data!.accountLabel }}</span>
                <span v-if="data!.connectedAt" class="text-muted"> since {{ when.format(new Date(data!.connectedAt)) }}</span>.
              </p>
              <div class="flex gap-2">
                <UButton color="neutral" variant="outline" icon="i-lucide-plug-zap" label="Test connection" :loading="busy" @click="test" />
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
                :description="`Clio only sends you back to ${redirectOrigin}. On the Mini, open ${redirectOrigin}/settings/integrations, sign in, and press Connect there.`"
              />
              <p v-else class="text-sm text-muted">
                You will be sent to Clio to approve read-only access, then brought back here.
              </p>
              <UButton icon="i-lucide-plug" label="Connect to Clio" to="/api/clio/connect" external :disabled="!onRightAddress" />
            </div>
          </div>
        </div>
      </UCard>

      <ClioImportCard v-if="data!.connected" class="mt-6" />
    </template>
  </UDashboardPanel>
</template>
