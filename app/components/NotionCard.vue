<script setup lang="ts">
/** Notion: the Client Hub (notes) and the task list. Read, plus adding a page or tag for a matter when asked. */
const toast = useToast()
const { data, refresh } = await useFetch('/api/integrations/notion')

interface Source { id: string, name: string }
const form = reactive({ token: '', clientHubId: null as string | null, tasksId: null as string | null })
watchEffect(() => {
  if (data.value) Object.assign(form, { clientHubId: data.value.settings.clientHubId, tasksId: data.value.settings.tasksId, token: '' })
})

const editingKey = ref(false)
const busy = ref(false)
const error = ref('')
const sources = ref<Source[]>([])
const sourcesError = ref('')

async function loadSources() {
  if (!data.value?.connected) return
  sourcesError.value = ''
  try {
    sources.value = (await $fetch('/api/integrations/notion/sources')).sources
  }
  catch (e: any) {
    sourcesError.value = e?.data?.statusMessage || 'Could not read the list of databases from Notion'
  }
}
onMounted(loadSources)
const items = computed(() => sources.value.map(s => ({ label: s.name, value: s.id })))

async function save() {
  busy.value = true
  error.value = ''
  try {
    const first = !data.value?.connected
    const res = await $fetch('/api/integrations/notion', { method: 'PUT', body: { token: form.token || undefined, clientHubId: form.clientHubId, tasksId: form.tasksId } })
    sources.value = res.sources
    editingKey.value = false
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: first ? `Connected to Notion (${res.workspace})` : 'Notion settings saved', color: 'success' })
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save'
  }
  finally {
    busy.value = false
  }
}

const confirmRemove = ref(false)
async function disconnect() {
  busy.value = true
  try {
    await $fetch('/api/integrations/notion', { method: 'DELETE' })
    confirmRemove.value = false
    sources.value = []
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: 'Disconnected from Notion', color: 'success' })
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
            Notion notes and tasks
          </h2>
          <p class="text-sm text-muted">
            Each matter shows the notes on its Client Hub page and its open tasks. The app reads from Notion. The one thing it can add there, when you press the button on a matter, is that matter's page and tag.
          </p>
        </div>
        <UBadge v-if="data!.ready" color="success" variant="subtle" label="Connected" />
        <UBadge v-else-if="data!.connected" color="warning" variant="subtle" label="Choose databases" />
        <UBadge v-else color="neutral" variant="subtle" label="Not set up" />
      </div>
    </template>

    <form class="space-y-5" @submit.prevent="save">
      <div v-if="!data!.connected || editingKey" class="space-y-3">
        <ol class="text-sm text-muted list-decimal ml-4 space-y-1">
          <li>
            At <a href="https://www.notion.so/profile/integrations" target="_blank" rel="noopener" class="text-primary hover:underline">notion.so/profile/integrations</a>,
            create a new <span class="text-default">internal</span> integration named "JL Practice Manager" in your workspace.
          </li>
          <li>Under Capabilities, tick <span class="text-default">Read content</span>. To let the app add a page and tag for a new matter, also tick <span class="text-default">Insert content</span> and <span class="text-default">Update content</span>; without them the app can only read.</li>
          <li>
            Under Access, give it the <span class="text-default">Client Hub</span> and <span class="text-default">ASJTasks</span> pages.
            (Or, in Notion, open each one, choose the ··· menu, Connections, and add the integration.)
          </li>
          <li>Copy the Internal Integration Secret and paste it here.</li>
        </ol>
        <UFormField label="Internal integration secret">
          <UInput v-model="form.token" type="password" autocomplete="off" spellcheck="false" class="w-full font-mono" placeholder="ntn_…" />
        </UFormField>
      </div>
      <div v-else class="flex items-center gap-3">
        <span class="text-sm text-muted flex-1">
          Secret saved and encrypted (ends {{ data!.keyHint }}){{ data!.workspace ? `, for ${data!.workspace}` : '' }}<span v-if="data!.connectedAt"> since {{ when.format(new Date(data!.connectedAt)) }}</span>.
        </span>
        <UButton color="neutral" variant="outline" size="xs" label="Replace" @click="editingKey = true" />
      </div>

      <template v-if="data!.connected">
        <UFormField label="Client Hub" help="The database with one page per matter, each holding that matter's notes.">
          <USelectMenu :model-value="form.clientHubId ?? undefined" :items="items" value-key="value" placeholder="Choose the Client Hub" class="w-full" @update:model-value="v => form.clientHubId = (v as string) ?? null" />
        </UFormField>
        <UFormField label="Task list" help="The Work database that ASJTasks keeps in step.">
          <USelectMenu :model-value="form.tasksId ?? undefined" :items="items" value-key="value" placeholder="Choose the task list" class="w-full" @update:model-value="v => form.tasksId = (v as string) ?? null" />
        </UFormField>
        <p v-if="sourcesError" class="text-sm text-error">
          {{ sourcesError }}
        </p>
        <p v-else-if="!items.length" class="text-sm text-muted">
          A database missing from these lists has not been shared with the integration in Notion yet.
        </p>
      </template>

      <UAlert v-if="error" color="error" variant="subtle" :title="error" />

      <div class="flex flex-wrap gap-2">
        <UButton type="submit" :label="data!.connected ? 'Save' : 'Connect'" :loading="busy" :disabled="!data!.connected && !form.token" />
        <UButton v-if="editingKey" color="neutral" variant="ghost" label="Cancel" @click="editingKey = false; form.token = ''" />
        <UButton v-if="data!.ready" color="neutral" variant="outline" icon="i-lucide-link" label="Match matters to Notion" to="/settings/notion" />
        <template v-if="data!.connected">
          <UButton v-if="!confirmRemove" color="error" variant="ghost" label="Disconnect" @click="confirmRemove = true" />
          <UButton v-else color="error" variant="soft" label="Yes, disconnect and forget the secret" :loading="busy" @click="disconnect" />
        </template>
      </div>
      <p v-if="data!.ready" class="text-xs text-muted">
        Notion is read when you open a matter or client, and the answer is kept for two minutes. Nothing runs in the background, and nothing on this computer is opened to the internet.
      </p>
    </form>
  </UCard>
</template>
