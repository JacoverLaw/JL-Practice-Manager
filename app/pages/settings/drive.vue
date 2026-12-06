<script setup lang="ts">
import { notionKey } from '#shared/notion'
import { driveFolderUrl, type DriveClient, type DriveFolder, type DriveMatter, type DriveSuggestion } from '#shared/drive'

definePageMeta({ area: 'settings' })

/**
 * Ties each client to its Drive folder and each matter to the folder inside
 * it. Everything here is saved in the app only; nothing in Drive is created,
 * renamed, moved or deleted.
 */
interface Links {
  google: { connected: boolean, hasDrive: boolean }
  root: { id: string, name: string | null } | null
  problem: string | null
  clients: DriveClient[]
  matters: DriveMatter[]
  clientFolders: DriveFolder[]
  matterFolders: DriveFolder[]
  suggestions: DriveSuggestion[]
}
const route = useRoute()
const toast = useToast()
const { data, refresh, status } = await useFetch<Links>('/api/drive/links', { lazy: true, server: false })

const clients = computed(() => data.value?.clients ?? [])
const matters = computed(() => data.value?.matters ?? [])
const folderById = computed(() => new Map([...(data.value?.clientFolders ?? []), ...(data.value?.matterFolders ?? [])].map(f => [f.id, f])))
const proposal = computed(() => new Map((data.value?.suggestions ?? []).map(s => [`${s.kind}:${s.id}`, s])))

// Changes wait here until Save. A key is "client:<id>" or "matter:<id>"; null means untied.
const drafts = ref<Record<string, string | null>>({})
const savedOf = (kind: 'client' | 'matter', id: string) =>
  (kind === 'client' ? clients.value.find(c => c.id === id)?.driveFolderId : matters.value.find(m => m.id === id)?.driveFolderId) ?? null
function current(kind: 'client' | 'matter', id: string): string | null {
  const k = `${kind}:${id}`
  return k in drafts.value ? drafts.value[k]! : savedOf(kind, id)
}
function put(kind: 'client' | 'matter', id: string, folderId: string | null) {
  const next = { ...drafts.value }
  if ((savedOf(kind, id) ?? null) === folderId) delete next[`${kind}:${id}`]
  else next[`${kind}:${id}`] = folderId
  drafts.value = next
}
const changed = computed(() => Object.keys(drafts.value).length)
const used = computed(() => {
  const map = new Map<string, string>()
  for (const c of clients.value) { const f = current('client', c.id); if (f) map.set(f, `client:${c.id}`) }
  for (const m of matters.value) { const f = current('matter', m.id); if (f) map.set(f, `matter:${m.id}`) }
  return map
})

/** A proposal still worth showing: nothing chosen yet, its folder still free, and (for a matter) inside the client's chosen folder. */
function offer(kind: 'client' | 'matter', id: string): DriveSuggestion | null {
  const s = proposal.value.get(`${kind}:${id}`)
  if (!s || current(kind, id) || used.value.has(s.folderId)) return null
  if (kind === 'matter') {
    // Inside the client's chosen folder, or the one proposed for the client while it has none.
    const m = matters.value.find(x => x.id === id)
    const parent = m ? current('client', m.clientId) ?? offer('client', m.clientId)?.folderId : null
    if (!parent || folderById.value.get(s.folderId)?.parentId !== parent) return null
  }
  return s
}
function accept(kind: 'client' | 'matter', id: string) {
  const s = offer(kind, id)
  if (!s) return
  // Taking a matter's proposal takes its client's too, since the matter folder sits inside it.
  if (kind === 'matter') {
    const m = matters.value.find(x => x.id === id)!
    if (!current('client', m.clientId)) accept('client', m.clientId)
  }
  put(kind, id, s.folderId)
}
function acceptAll() {
  let n = 0
  // Clients first, so their matters' proposals hold.
  for (const c of clients.value) if (offer('client', c.id)) { accept('client', c.id); n++ }
  for (const m of matters.value) if (offer('matter', m.id)) { accept('matter', m.id); n++ }
  toast.add({ title: `${n} proposal${n === 1 ? '' : 's'} accepted`, description: 'Look them over, then press Save.', color: 'success' })
}
const offers = computed(() => clients.value.filter(c => offer('client', c.id)).length + matters.value.filter(m => offer('matter', m.id)).length)

// The list: each client, then its matters.
const q = ref(String(route.query.q ?? ''))
const show = ref<'all' | 'untied' | 'proposed' | 'changed'>('all')
const SHOW = [
  { label: 'Everything', value: 'all' },
  { label: 'Not tied yet', value: 'untied' },
  { label: 'With a proposal', value: 'proposed' },
  { label: 'Changed, not saved', value: 'changed' }
]
const mattersOf = computed(() => {
  const map = new Map<string, DriveMatter[]>()
  for (const m of matters.value) map.set(m.clientId, [...(map.get(m.clientId) ?? []), m])
  return map
})
function fits(kind: 'client' | 'matter', id: string) {
  if (show.value === 'untied') return !current(kind, id)
  if (show.value === 'proposed') return !!offer(kind, id)
  if (show.value === 'changed') return `${kind}:${id}` in drafts.value
  return true
}
const groups = computed(() => {
  const words = notionKey(q.value)
  const number = q.value.trim().replace(/^#/, '')
  return clients.value.map((c) => {
    const own = mattersOf.value.get(c.id) ?? []
    const named = !words || notionKey(c.name).includes(words)
    const list = own.filter(m => (named || m.number === number || notionKey(`${m.title} ${m.notionName ?? ''}`).includes(words)) && fits('matter', m.id))
    const showClient = (named || list.length > 0) && (fits('client', c.id) || list.length > 0)
    return { client: c, matters: showClient ? list : [], shown: showClient }
  }).filter(g => g.shown)
})
const counts = computed(() => ({
  clients: clients.value.filter(c => current('client', c.id)).length,
  matters: matters.value.filter(m => current('matter', m.id)).length
}))
/** Client folders nobody is tied to, so stray folders are easy to spot. */
const spare = computed(() => (data.value?.clientFolders ?? []).filter(f => !used.value.has(f.id)))

const label = (folderId: string | null) => folderId ? folderById.value.get(folderId)?.name ?? 'Folder not found under the chosen folder' : null

// Choosing a folder by hand
const editing = ref<{ kind: 'client' | 'matter', id: string, title: string, description: string } | null>(null)
const editOpen = computed({ get: () => !!editing.value, set: (v) => { if (!v) editing.value = null } })
const choice = ref<string | undefined>()
function edit(kind: 'client' | 'matter', id: string) {
  if (kind === 'client') {
    const c = clients.value.find(x => x.id === id)!
    editing.value = { kind, id, title: c.name, description: 'The client\'s folder, inside the chosen folder.' }
  }
  else {
    const m = matters.value.find(x => x.id === id)!
    editing.value = { kind, id, title: m.clientName, description: `#${m.number} · ${m.title}` }
  }
  choice.value = current(kind, id) ?? offer(kind, id)?.folderId ?? undefined
}
const choices = computed(() => {
  const e = editing.value
  if (!e) return []
  const mine = `${e.kind}:${e.id}`
  let folders: DriveFolder[]
  if (e.kind === 'client') folders = data.value?.clientFolders ?? []
  else {
    const parent = current('client', matters.value.find(m => m.id === e.id)!.clientId)
    folders = (data.value?.matterFolders ?? []).filter(f => f.parentId === parent)
  }
  return folders.map((f) => {
    const holder = used.value.get(f.id)
    const taken = !!holder && holder !== mine
    return { label: taken ? `${f.name} (already tied)` : f.name, value: f.id, disabled: taken }
  })
})
const clientFolderMissing = computed(() => editing.value?.kind === 'matter' && !current('client', matters.value.find(m => m.id === editing.value!.id)!.clientId))
function applyEdit() {
  if (!editing.value) return
  put(editing.value.kind, editing.value.id, choice.value ?? null)
  editing.value = null
}
function untie() {
  if (!editing.value) return
  put(editing.value.kind, editing.value.id, null)
  editing.value = null
}

const saving = ref(false)
async function save() {
  saving.value = true
  try {
    const entries = Object.entries(drafts.value)
    const body = {
      clients: entries.filter(([k]) => k.startsWith('client:')).map(([k, v]) => ({ contactId: k.slice(7), driveFolderId: v })),
      matters: entries.filter(([k]) => k.startsWith('matter:')).map(([k, v]) => ({ matterId: k.slice(7), driveFolderId: v }))
    }
    const res = await $fetch('/api/drive/links', { method: 'PUT', body })
    drafts.value = {}
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: `Saved ${res.changed} change${res.changed === 1 ? '' : 's'}`, color: 'success' })
  }
  catch (e: any) {
    toast.add({ title: e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save', color: 'error' })
  }
  finally {
    saving.value = false
  }
}
const reloading = ref(false)
async function reload() {
  reloading.value = true
  try {
    data.value = await $fetch<Links>('/api/drive/links', { query: { fresh: 1 } })
  }
  finally {
    reloading.value = false
  }
}
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Match folders in Google Drive">
        <template #leading>
          <UButton icon="i-lucide-arrow-left" color="neutral" variant="ghost" to="/settings/integrations?i=drive" aria-label="Back to integrations" />
        </template>
        <template #right>
          <UButton color="neutral" variant="ghost" icon="i-lucide-refresh-cw" label="Read Drive again" :loading="reloading" class="hidden md:inline-flex" @click="reload" />
          <UButton icon="i-lucide-save" :label="changed ? `Save ${changed} change${changed === 1 ? '' : 's'}` : 'Save'" :disabled="!changed" :loading="saving" @click="save" />
        </template>
      </AppNavbar>
    </template>

    <template #body>
      <div v-if="status === 'pending' && !data" class="text-muted text-sm">
        Reading Drive…
      </div>
      <template v-else-if="data">
        <UAlert
          v-if="!data.google.hasDrive || !data.root"
          color="warning"
          variant="subtle"
          icon="i-lucide-plug"
          :title="!data.google.hasDrive ? 'Google is not allowed to read Drive yet' : 'Choose the folder holding the client folders first'"
          :actions="[{ label: 'Open Drive settings', to: '/settings/integrations?i=drive', color: 'neutral', variant: 'outline' }]"
        />
        <UAlert v-if="data.problem" color="error" variant="subtle" icon="i-lucide-triangle-alert" :title="data.problem" />

        <p class="text-muted max-w-3xl text-sm">
          Each client has a folder inside <span class="text-default">{{ data.root?.name ?? 'the chosen folder' }}</span>, and each matter a folder inside its client's.
          Choosing them here only tells the app which folder is which. <span class="text-default">Nothing in Drive is created, renamed, moved or deleted.</span>
          Folders are followed by their id, so renaming one in Drive later keeps the tie.
        </p>

        <div class="flex flex-wrap items-center gap-3">
          <UInput v-model="q" icon="i-lucide-search" placeholder="Search client, matter or number" class="w-72" />
          <USelect v-model="show" :items="SHOW" class="w-52" />
          <span class="text-sm text-muted flex-1">
            {{ counts.clients }} of {{ clients.length }} clients and {{ counts.matters }} of {{ matters.length }} matters tied · {{ spare.length }} client folder{{ spare.length === 1 ? '' : 's' }} not used
          </span>
          <UButton v-if="offers" color="primary" variant="soft" icon="i-lucide-wand-sparkles" :label="`Accept ${offers} proposal${offers === 1 ? '' : 's'}`" @click="acceptAll" />
        </div>

        <div class="shrink-0 overflow-x-auto rounded-lg border border-default">
          <table class="w-full text-sm">
            <thead class="bg-elevated/50 text-left text-muted">
              <tr>
                <th class="px-3 py-2 font-medium">
                  Client or matter
                </th>
                <th class="px-3 py-2 font-medium">
                  Drive folder
                </th>
                <th class="px-3 py-2" />
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <template v-for="g in groups" :key="g.client.id">
                <tr :class="`client:${g.client.id}` in drafts ? 'bg-primary/5' : 'bg-elevated/25'">
                  <td class="px-3 py-2 align-top">
                    <NuxtLink :to="`/contacts/${g.client.id}`" class="font-semibold text-highlighted hover:underline">{{ g.client.name }}</NuxtLink>
                  </td>
                  <td class="px-3 py-2 align-top">
                    <span v-if="current('client', g.client.id)" class="inline-flex items-center gap-1.5">
                      <UIcon name="i-lucide-folder" class="size-4 text-muted shrink-0" />{{ label(current('client', g.client.id)) }}
                    </span>
                    <span v-else-if="offer('client', g.client.id)" class="text-muted italic">
                      {{ label(offer('client', g.client.id)!.folderId) }}
                      <span class="not-italic text-xs">· {{ offer('client', g.client.id)!.reason }}</span>
                    </span>
                    <span v-else class="text-dimmed">None yet</span>
                  </td>
                  <td class="px-3 py-2 align-top text-right whitespace-nowrap">
                    <UButton v-if="offer('client', g.client.id)" color="primary" variant="soft" size="xs" label="Accept" @click="accept('client', g.client.id)" />
                    <UButton v-if="current('client', g.client.id)" color="neutral" variant="ghost" size="xs" icon="i-lucide-external-link" :to="driveFolderUrl(current('client', g.client.id)!)" target="_blank" :aria-label="`Open ${g.client.name} in Drive`" />
                    <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-pencil" :aria-label="`Choose the folder for ${g.client.name}`" @click="edit('client', g.client.id)" />
                  </td>
                </tr>
                <tr v-for="m in g.matters" :key="m.id" :class="`matter:${m.id}` in drafts ? 'bg-primary/5' : ''">
                  <td class="py-2 pr-3 pl-8 align-top">
                    <div class="flex items-baseline gap-2">
                      <span class="font-mono text-xs text-muted w-8 shrink-0">#{{ m.number }}</span>
                      <NuxtLink :to="`/matters/${m.id}`" class="hover:underline truncate max-w-80">{{ m.title }}</NuxtLink>
                      <span v-if="m.closed" class="text-xs text-muted">closed</span>
                    </div>
                  </td>
                  <td class="px-3 py-2 align-top">
                    <span v-if="current('matter', m.id)" class="inline-flex items-center gap-1.5">
                      <UIcon name="i-lucide-folder" class="size-4 text-muted shrink-0" />{{ label(current('matter', m.id)) }}
                    </span>
                    <span v-else-if="offer('matter', m.id)" class="text-muted italic">
                      {{ label(offer('matter', m.id)!.folderId) }}
                      <span class="not-italic text-xs">· {{ offer('matter', m.id)!.reason }}</span>
                    </span>
                    <span v-else class="text-dimmed">None yet</span>
                  </td>
                  <td class="px-3 py-2 align-top text-right whitespace-nowrap">
                    <UButton v-if="offer('matter', m.id)" color="primary" variant="soft" size="xs" label="Accept" @click="accept('matter', m.id)" />
                    <UButton v-if="current('matter', m.id)" color="neutral" variant="ghost" size="xs" icon="i-lucide-external-link" :to="driveFolderUrl(current('matter', m.id)!)" target="_blank" :aria-label="`Open #${m.number} in Drive`" />
                    <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-pencil" :aria-label="`Choose the folder for #${m.number}`" @click="edit('matter', m.id)" />
                  </td>
                </tr>
              </template>
              <tr v-if="!groups.length">
                <td colspan="3" class="px-3 py-8 text-center text-muted">
                  Nothing fits that.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="text-xs text-muted">
          Grey italics are proposals, not yet accepted. Shaded rows have changes waiting for Save.
        </p>

        <UCard v-if="spare.length && data.root" :ui="{ body: 'p-0 sm:p-0' }" class="max-w-3xl shrink-0">
          <template #header>
            <h2 class="font-semibold">
              Client folders no client uses
            </h2>
            <p class="text-sm text-muted">
              Left alone. Pick one for a client with the pencil above if it belongs to it.
            </p>
          </template>
          <ul class="divide-y divide-default max-h-72 overflow-y-auto">
            <li v-for="f in spare" :key="f.id" class="px-4 py-2 flex items-center gap-2 text-sm">
              <UIcon name="i-lucide-folder" class="size-4 text-muted shrink-0" />
              <span class="flex-1 truncate">{{ f.name }}<span v-if="f.description && f.description !== f.name" class="text-muted"> · Clio called it {{ f.description }}</span></span>
              <UButton color="neutral" variant="link" size="xs" label="Open in Drive" trailing-icon="i-lucide-external-link" :to="f.url" target="_blank" />
            </li>
          </ul>
        </UCard>
      </template>

      <UModal v-model:open="editOpen" :title="editing?.title ?? ''" :description="editing?.description ?? ''">
        <template #body>
          <form class="space-y-4" @submit.prevent="applyEdit">
            <UAlert v-if="clientFolderMissing" color="warning" variant="subtle" title="Choose the client's folder first" description="A matter's folder is picked from inside its client's folder." />
            <UFormField v-else label="Drive folder" :help="editing?.kind === 'client' ? 'Folders already tied to another client cannot be picked.' : 'The folders inside this client\'s folder. Folders already tied to another matter cannot be picked.'">
              <div class="flex gap-2">
                <USelectMenu v-model="choice" :items="choices" value-key="value" placeholder="None" class="flex-1 min-w-0" />
                <UButton v-if="choice" color="neutral" variant="ghost" icon="i-lucide-x" aria-label="Clear the folder" @click="choice = undefined" />
              </div>
            </UFormField>
            <div class="flex justify-between gap-2">
              <UButton color="error" variant="ghost" label="Untie from Drive" @click="untie" />
              <div class="flex gap-2">
                <UButton color="neutral" variant="ghost" label="Cancel" @click="editing = null" />
                <UButton type="submit" label="Done" :disabled="clientFolderMissing" />
              </div>
            </div>
          </form>
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
