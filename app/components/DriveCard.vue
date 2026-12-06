<script setup lang="ts">
import { driveFolderUrl, type DriveClient, type DriveFolder, type DriveMatter, type DriveSuggestion } from '#shared/drive'

/** Google Drive: which folder holds the client folders, and how many clients and matters are tied to theirs. */
const toast = useToast()
interface Links {
  google: { connected: boolean, hasDrive: boolean }
  root: { id: string, name: string | null } | null
  roots: DriveFolder[]
  guessedRootId: string | null
  problem: string | null
  clients: DriveClient[]
  matters: DriveMatter[]
  clientFolders: DriveFolder[]
  matterFolders: DriveFolder[]
  suggestions: DriveSuggestion[]
}
const { data, refresh, status } = await useFetch<Links>('/api/drive/links', { lazy: true, server: false })

const rootId = ref<string | undefined>()
watch(data, (d) => {
  if (d) rootId.value = d.root?.id ?? d.guessedRootId ?? undefined
}, { immediate: true })
const rootItems = computed(() => {
  const items = (data.value?.roots ?? []).map(f => ({ label: f.name, value: f.id }))
  // A chosen folder that is no longer at the top of My Drive still shows.
  const root = data.value?.root
  if (root && !items.some(i => i.value === root.id)) items.unshift({ label: root.name ?? 'Chosen folder', value: root.id })
  return items
})
const choosingRoot = ref(false)
const busy = ref(false)
async function saveRoot() {
  const folder = rootItems.value.find(i => i.value === rootId.value)
  if (!folder) return
  busy.value = true
  try {
    await $fetch('/api/drive/root', { method: 'PUT', body: { rootId: folder.value, rootName: folder.label } })
    choosingRoot.value = false
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: `Client folders are in "${folder.label}"`, color: 'success' })
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not save', color: 'error' })
  }
  finally {
    busy.value = false
  }
}

const tiedClients = computed(() => (data.value?.clients ?? []).filter(c => c.driveFolderId).length)
const tiedMatters = computed(() => (data.value?.matters ?? []).filter(m => m.driveFolderId).length)
</script>

<template>
  <UCard class="max-w-2xl">
    <template #header>
      <div class="flex items-center justify-between gap-3">
        <div>
          <h2 class="font-semibold">
            Client and matter folders
          </h2>
          <p class="text-sm text-muted">
            Ties each client and matter to its folder in Google Drive, so you can open it from the app.
            <span class="text-default">For now the app only reads Drive: it never creates, renames, moves or deletes anything there.</span>
          </p>
        </div>
        <UBadge v-if="data?.google.hasDrive && data.root" color="success" variant="subtle" label="Connected" />
        <UBadge v-else-if="data?.google.connected" color="warning" variant="subtle" label="Needs a step" />
        <UBadge v-else color="neutral" variant="subtle" label="Not set up" />
      </div>
    </template>

    <div v-if="status === 'pending' && !data" class="text-sm text-muted">
      Reading Drive…
    </div>
    <div v-else-if="data" class="space-y-5">
      <!-- Step 1: Google with Drive -->
      <div>
        <div class="flex items-center gap-2 mb-2">
          <UIcon :name="data.google.hasDrive ? 'i-lucide-circle-check' : 'i-lucide-circle'" :class="data.google.hasDrive ? 'text-success' : 'text-muted'" class="size-4" />
          <h3 class="font-medium">
            1. Google connection with Drive
          </h3>
        </div>
        <p v-if="data.google.hasDrive" class="ml-6 text-sm text-muted">
          Uses the same Google connection as Gmail and Calendar.
        </p>
        <div v-else class="ml-6 space-y-2">
          <p class="text-sm text-muted">
            {{ data.google.connected
              ? 'Google is connected for Gmail and Calendar, but not yet allowed to read Drive. Turn on the Google Drive API in the Google Cloud project, then connect Google again on the Mini and leave Drive ticked.'
              : 'Set up the Google connection first (it also captures time from Gmail and Calendar). Turn on the Google Drive API in the Google Cloud project as well.' }}
          </p>
          <UButton color="neutral" variant="outline" size="sm" label="Open Google settings" to="/settings/integrations?i=google" />
        </div>
      </div>

      <!-- Step 2: the folder holding the client folders -->
      <div v-if="data.google.hasDrive">
        <div class="flex items-center gap-2 mb-2">
          <UIcon :name="data.root ? 'i-lucide-circle-check' : 'i-lucide-circle'" :class="data.root ? 'text-success' : 'text-muted'" class="size-4" />
          <h3 class="font-medium">
            2. Folder holding the client folders
          </h3>
        </div>
        <UAlert v-if="data.problem" class="ml-6 mb-2 w-auto" color="error" variant="subtle" icon="i-lucide-triangle-alert" :title="data.problem" />
        <div v-if="data.root && !choosingRoot" class="ml-6 flex items-center gap-3">
          <UIcon name="i-lucide-folder" class="size-4 text-muted" />
          <span class="text-sm flex-1">
            <span class="font-medium">{{ data.root.name }}</span>
            <span class="text-muted"> · {{ data.clientFolders.length }} client folder{{ data.clientFolders.length === 1 ? '' : 's' }}, {{ data.matterFolders.length }} matter folder{{ data.matterFolders.length === 1 ? '' : 's' }}</span>
          </span>
          <UButton color="neutral" variant="link" size="xs" label="Open in Drive" trailing-icon="i-lucide-external-link" :to="driveFolderUrl(data.root.id)" target="_blank" />
          <UButton color="neutral" variant="outline" size="xs" label="Change" @click="choosingRoot = true" />
        </div>
        <form v-else class="ml-6 space-y-3" @submit.prevent="saveRoot">
          <p class="text-sm text-muted">
            The folder at the top of My Drive with one folder per client inside it. Clio's Drive link made one called "Clio".
            Renaming it in Drive later is fine: the app follows it by its id.
          </p>
          <USelectMenu v-model="rootId" :items="rootItems" value-key="value" placeholder="Choose a folder" class="w-full" />
          <div class="flex gap-2">
            <UButton type="submit" label="Save" :loading="busy" :disabled="!rootId" />
            <UButton v-if="data.root" color="neutral" variant="ghost" label="Cancel" @click="choosingRoot = false" />
          </div>
        </form>
      </div>

      <!-- Step 3: match -->
      <div v-if="data.google.hasDrive && data.root">
        <div class="flex items-center gap-2 mb-2">
          <UIcon :name="tiedClients || tiedMatters ? 'i-lucide-circle-check' : 'i-lucide-circle'" :class="tiedClients || tiedMatters ? 'text-success' : 'text-muted'" class="size-4" />
          <h3 class="font-medium">
            3. Match clients and matters to folders
          </h3>
        </div>
        <div class="ml-6 space-y-2">
          <p class="text-sm text-muted">
            {{ tiedClients }} of {{ data.clients.length }} clients and {{ tiedMatters }} of {{ data.matters.length }} matters tied
            <template v-if="data.suggestions.length">
              · {{ data.suggestions.length }} proposal{{ data.suggestions.length === 1 ? '' : 's' }} waiting
            </template>
          </p>
          <UButton color="neutral" variant="outline" icon="i-lucide-link" label="Match folders" to="/settings/drive" />
        </div>
      </div>
    </div>
  </UCard>
</template>
