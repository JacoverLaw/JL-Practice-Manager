<script setup lang="ts">
import { notionKey, parseNamesPaste, type HubPage, type LinkMatter, type LinkSuggestion } from '#shared/notion'

definePageMeta({ area: 'settings' })

/**
 * Ties each matter to Notion: the short name it goes by there, the Client Hub
 * page holding its notes, and the tag on its tasks. Everything here is saved
 * in the app only; nothing in Notion is created or renamed.
 */
type Row = LinkMatter & { closed: boolean }
interface Link { notionName: string | null, notionPageId: string | null, notionTag: string | null }

const route = useRoute()
const toast = useToast()
const { data, refresh, status } = await useFetch<{ connected: boolean, ready: boolean, problem: string | null, matters: Row[], pages: HubPage[], tags: string[], suggestions: LinkSuggestion[] }>('/api/notion/links', { lazy: true, server: false })

const matters = computed(() => data.value?.matters ?? [])
const pages = computed(() => data.value?.pages ?? [])
const tags = computed(() => data.value?.tags ?? [])
const pageById = computed(() => new Map(pages.value.map(p => [p.id, p])))
const suggestionFor = computed(() => new Map((data.value?.suggestions ?? []).map(s => [s.matterId, s])))

// Changes wait here until Save.
const drafts = ref<Record<string, Link>>({})
const saved = (m: Row): Link => ({ notionName: m.notionName, notionPageId: m.notionPageId, notionTag: m.notionTag })
const current = (m: Row): Link => drafts.value[m.id] ?? saved(m)
const same = (a: Link, b: Link) => (a.notionName ?? '') === (b.notionName ?? '') && (a.notionPageId ?? '') === (b.notionPageId ?? '') && (a.notionTag ?? '') === (b.notionTag ?? '')
function put(m: Row, link: Link) {
  const next = { ...drafts.value }
  if (same(link, saved(m))) delete next[m.id]
  else next[m.id] = link
  drafts.value = next
}
const changed = computed(() => Object.keys(drafts.value).length)
const tied = (l: Link) => !!(l.notionPageId || l.notionTag || l.notionName)

/** A proposal still worth showing: the matter has nothing chosen for what it offers. */
function offer(m: Row): LinkSuggestion | null {
  const s = suggestionFor.value.get(m.id)
  if (!s) return null
  const c = current(m)
  const adds = (!c.notionName && s.notionName) || (!c.notionPageId && s.notionPageId) || (!c.notionTag && s.notionTag)
  // A page chosen by hand for another matter since is no longer on offer.
  const pageFree = !s.notionPageId || !matters.value.some(x => x.id !== m.id && current(x).notionPageId === s.notionPageId)
  return adds && pageFree ? s : null
}
function accept(m: Row) {
  const s = offer(m)
  if (!s) return
  const c = current(m)
  put(m, { notionName: c.notionName ?? s.notionName, notionPageId: c.notionPageId ?? s.notionPageId, notionTag: c.notionTag ?? s.notionTag })
}
/** Only proposals that found something in Notion; a bare name is left for when it is needed. */
const solid = computed(() => matters.value.filter((m) => { const s = offer(m); return !!s && !!(s.notionPageId || s.notionTag) }))
function acceptAll() {
  const n = solid.value.length
  for (const m of solid.value) accept(m)
  toast.add({ title: `${n} proposal${n === 1 ? '' : 's'} accepted`, description: 'Look them over, then press Save.', color: 'success' })
}

// List
const q = ref(String(route.query.q ?? ''))
const show = ref<'all' | 'untied' | 'proposed' | 'changed'>('all')
const SHOW = [
  { label: 'All matters', value: 'all' },
  { label: 'Not tied yet', value: 'untied' },
  { label: 'With a proposal', value: 'proposed' },
  { label: 'Changed, not saved', value: 'changed' }
]
const rows = computed(() => {
  const words = notionKey(q.value)
  return matters.value.filter((m) => {
    const c = current(m)
    if (show.value === 'untied' && tied(c)) return false
    if (show.value === 'proposed' && !offer(m)) return false
    if (show.value === 'changed' && !drafts.value[m.id]) return false
    if (!words) return true
    return m.number === q.value.trim().replace(/^#/, '') || notionKey(`${m.clientName} ${m.title} ${c.notionName ?? ''} ${c.notionTag ?? ''}`).includes(words)
  })
})
const counts = computed(() => ({
  tied: matters.value.filter(m => tied(current(m))).length,
  withPage: matters.value.filter(m => current(m).notionPageId).length
}))
/** Client Hub pages no matter points at, so stray pages are easy to spot. */
const spare = computed(() => {
  const used = new Set(matters.value.map(m => current(m).notionPageId).filter(Boolean))
  return pages.value.filter(p => !used.has(p.id))
})

// Editing one matter
const editing = ref<Row | null>(null)
const editOpen = computed({ get: () => !!editing.value, set: (v) => { if (!v) editing.value = null } })
const form = reactive<{ notionName: string, notionPageId: string | undefined, notionTag: string | undefined }>({ notionName: '', notionPageId: undefined, notionTag: undefined })
function edit(m: Row) {
  const c = current(m)
  const s = offer(m)
  Object.assign(form, { notionName: c.notionName ?? s?.notionName ?? '', notionPageId: c.notionPageId ?? s?.notionPageId ?? undefined, notionTag: c.notionTag ?? s?.notionTag ?? undefined })
  editing.value = m
}
const pageItems = computed(() => {
  const mine = editing.value?.id
  const held = new Map(matters.value.filter(m => m.id !== mine && current(m).notionPageId).map(m => [current(m).notionPageId!, m]))
  return pages.value.map(p => ({ label: held.has(p.id) ? `${p.title} (matter #${held.get(p.id)!.number})` : p.title, value: p.id, disabled: held.has(p.id) }))
})
function applyEdit() {
  if (!editing.value) return
  put(editing.value, { notionName: form.notionName.trim() || null, notionPageId: form.notionPageId ?? null, notionTag: form.notionTag ?? null })
  editing.value = null
}
function clearEdit() {
  if (!editing.value) return
  put(editing.value, { notionName: null, notionPageId: null, notionTag: null })
  editing.value = null
}

// Pasting the names sheet
const pasting = ref(false)
const pasted = ref('')
const pasteResult = ref<{ applied: number, unknownMatters: string[], unknownPages: string[], unknownTags: string[] } | null>(null)
const pasteError = ref('')
function applyPaste() {
  pasteError.value = ''
  pasteResult.value = null
  const { rows: lines, problem } = parseNamesPaste(pasted.value)
  if (problem) {
    pasteError.value = problem
    return
  }
  const byNumber = new Map(matters.value.map(m => [m.number, m]))
  const pageByName = new Map(pages.value.map(p => [notionKey(p.title), p]))
  const tagByName = new Map(tags.value.map(t => [notionKey(t), t]))
  const result = { applied: 0, unknownMatters: [] as string[], unknownPages: [] as string[], unknownTags: [] as string[] }
  // A page listed beside several of a client's matters goes to one of them: the matter named like the page, else the one with the plain client name, else the first.
  const owner = new Map<string, string>()
  for (const prefer of [(l: typeof lines[number], title: string) => notionKey(l.notionName) === notionKey(title), (l: typeof lines[number]) => !(l.notionName ?? '').includes(' - '), () => true]) {
    for (const line of lines) {
      const page = line.page ? pageByName.get(notionKey(line.page)) : undefined
      if (page && byNumber.has(line.number) && !owner.has(page.id) && prefer(line, page.title)) owner.set(page.id, line.number)
    }
  }
  for (const line of lines) {
    const m = byNumber.get(line.number)
    if (!m) {
      result.unknownMatters.push(`#${line.number}`)
      continue
    }
    const c = current(m)
    const page = line.page ? pageByName.get(notionKey(line.page)) : undefined
    const tag = line.tag ? tagByName.get(notionKey(line.tag)) : undefined
    if (line.page && !page) result.unknownPages.push(line.page)
    if (line.tag && !tag) result.unknownTags.push(line.tag)
    const usePage = page && owner.get(page.id) === line.number ? page.id : null
    put(m, { notionName: line.notionName ?? c.notionName, notionPageId: usePage ?? c.notionPageId, notionTag: tag ?? c.notionTag })
    result.applied++
  }
  pasteResult.value = result
}

// Active / Inactive on Client Hub pages, following each matter's status in the app.
interface Mismatch { matterId: string, number: string, title: string, clientName: string, pageId: string, pageTitle: string, now: string | null, want: 'Active' | 'Inactive' }
const { data: activity, refresh: refreshActivity } = await useFetch<{ column: boolean, checked: number, wrong: Mismatch[] }>('/api/notion/active', { lazy: true, server: false })
const showWrong = ref(false)
const matching = ref(false)
async function matchActive() {
  matching.value = true
  try {
    const res = await $fetch<{ changed: number, failed: string[] }>('/api/notion/active', { method: 'POST' })
    await refreshActivity()
    toast.add({
      title: `Marked ${res.changed} page${res.changed === 1 ? '' : 's'}`,
      description: res.failed.length ? `Notion refused: ${res.failed.join(', ')}` : undefined,
      color: res.failed.length ? 'warning' : 'success'
    })
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not update Notion', color: 'error' })
  }
  finally {
    matching.value = false
  }
}

const saving = ref(false)
async function save() {
  saving.value = true
  try {
    const links = Object.entries(drafts.value).map(([matterId, l]) => ({ matterId, ...l }))
    const res = await $fetch('/api/notion/links', { method: 'PUT', body: { links } })
    drafts.value = {}
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: `Saved ${res.changed} matter${res.changed === 1 ? '' : 's'}`, color: 'success' })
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
    data.value = await $fetch('/api/notion/links', { query: { fresh: 1 } })
  }
  finally {
    reloading.value = false
  }
}
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Match matters to Notion">
        <template #leading>
          <UButton icon="i-lucide-arrow-left" color="neutral" variant="ghost" to="/settings/integrations?i=notion" aria-label="Back to integrations" />
        </template>
        <template #right>
          <UButton color="neutral" variant="ghost" icon="i-lucide-refresh-cw" label="Read Notion again" :loading="reloading" class="hidden md:inline-flex" @click="reload" />
          <UButton color="neutral" variant="outline" icon="i-lucide-clipboard-paste" label="Paste the names sheet" @click="pasting = true; pasteResult = null" />
          <UButton icon="i-lucide-save" :label="changed ? `Save ${changed} change${changed === 1 ? '' : 's'}` : 'Save'" :disabled="!changed" :loading="saving" @click="save" />
        </template>
      </AppNavbar>
    </template>

    <template #body>
      <div v-if="status === 'pending' && !data" class="text-muted text-sm">
        Reading Notion…
      </div>
      <template v-else-if="data">
        <UAlert
          v-if="!data.ready"
          color="warning"
          variant="subtle"
          icon="i-lucide-plug"
          :title="data.connected ? 'Choose the Client Hub and the task list first' : 'Notion is not connected yet'"
          description="Names can still be set here, but pages and tags can only be chosen once Notion is connected."
          :actions="[{ label: 'Open Notion settings', to: '/settings/integrations?i=notion', color: 'neutral', variant: 'outline' }]"
        />
        <UAlert v-if="data.problem" color="error" variant="subtle" icon="i-lucide-triangle-alert" :title="data.problem" />

        <p class="text-muted max-w-3xl text-sm">
          Each matter has one page in the Client Hub and one tag on its tasks, both under the same short name.
          Choosing them here only tells the app where to look. <span class="text-default">Nothing in Notion is created, renamed or deleted.</span>
          The one thing the app keeps up to date on a page is its Active or Inactive status.
          A matter with no page or tag yet is fine: it gets them the first time it needs a note or a task.
        </p>

        <div class="flex flex-wrap items-center gap-3">
          <UInput v-model="q" icon="i-lucide-search" placeholder="Search client, matter or number" class="w-72" />
          <USelect v-model="show" :items="SHOW" class="w-52" />
          <span class="text-sm text-muted flex-1">
            {{ counts.tied }} of {{ matters.length }} matters tied · {{ counts.withPage }} with a page · {{ spare.length }} Client Hub page{{ spare.length === 1 ? '' : 's' }} not used
          </span>
          <UButton v-if="solid.length" color="primary" variant="soft" icon="i-lucide-wand-sparkles" :label="`Accept ${solid.length} proposal${solid.length === 1 ? '' : 's'}`" @click="acceptAll" />
        </div>

        <div class="shrink-0 overflow-x-auto rounded-lg border border-default">
          <table class="w-full text-sm">
            <thead class="bg-elevated/50 text-left text-muted">
              <tr>
                <th class="px-3 py-2 font-medium">
                  Matter
                </th>
                <th class="px-3 py-2 font-medium">
                  Notion name
                </th>
                <th class="px-3 py-2 font-medium">
                  Client Hub page
                </th>
                <th class="px-3 py-2 font-medium">
                  Task tag today
                </th>
                <th class="px-3 py-2" />
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-for="m in rows" :key="m.id" :class="drafts[m.id] ? 'bg-primary/5' : ''">
                <td class="px-3 py-2 align-top">
                  <div class="flex items-baseline gap-2">
                    <span class="font-mono text-xs text-muted w-8 shrink-0">#{{ m.number }}</span>
                    <div class="min-w-0">
                      <NuxtLink :to="`/matters/${m.id}`" class="font-medium text-highlighted hover:underline">{{ m.clientName }}</NuxtLink>
                      <div class="text-muted truncate max-w-64">
                        {{ m.title }}<span v-if="m.closed"> · closed</span>
                      </div>
                    </div>
                  </div>
                </td>
                <template v-for="c in [current(m)]" :key="m.id">
                  <td class="px-3 py-2 align-top">
                    <span v-if="c.notionName" class="text-highlighted">{{ c.notionName }}</span>
                    <span v-else-if="offer(m)" class="text-muted italic">{{ offer(m)!.notionName }}</span>
                    <span v-else class="text-dimmed">Not set</span>
                  </td>
                  <td class="px-3 py-2 align-top">
                    <span v-if="c.notionPageId">{{ pageById.get(c.notionPageId)?.title ?? 'Page not found in the Client Hub' }}</span>
                    <span v-else-if="offer(m)?.notionPageId" class="text-muted italic">
                      {{ pageById.get(offer(m)!.notionPageId!)?.title }}
                      <span class="not-italic text-xs">· {{ offer(m)!.reason }}</span>
                    </span>
                    <span v-else class="text-dimmed">None yet</span>
                  </td>
                  <td class="px-3 py-2 align-top">
                    <UBadge v-if="c.notionTag" color="neutral" variant="subtle" :label="c.notionTag" />
                    <span v-else-if="offer(m)?.notionTag" class="text-muted italic">{{ offer(m)!.notionTag }}</span>
                    <span v-else class="text-dimmed">None yet</span>
                  </td>
                </template>
                <td class="px-3 py-2 align-top text-right whitespace-nowrap">
                  <UButton v-if="offer(m)" color="primary" variant="soft" size="xs" label="Accept" @click="accept(m)" />
                  <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-pencil" :aria-label="`Change ${m.clientName}, ${m.title}`" @click="edit(m)" />
                </td>
              </tr>
              <tr v-if="!rows.length">
                <td colspan="5" class="px-3 py-8 text-center text-muted">
                  No matters fit that.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="text-xs text-muted">
          Grey italics are proposals, not yet accepted. Shaded rows have changes waiting for Save.
        </p>

        <UCard v-if="data.ready && activity?.column" :ui="{ body: 'p-0 sm:p-0' }" class="max-w-3xl shrink-0">
          <template #header>
            <div class="flex items-start gap-3">
              <div class="flex-1">
                <h2 class="font-semibold">
                  Active and Inactive in the Client Hub
                </h2>
                <p class="text-sm text-muted">
                  Each page's Status follows its matter: Active while the matter is open, Inactive once it is closed.
                  New pages and status changes in the app update it on their own.
                  <template v-if="activity.wrong.length">
                    {{ activity.wrong.length }} of {{ activity.checked }} pages do not match yet.
                  </template>
                  <span v-else class="text-default">All {{ activity.checked }} pages match.</span>
                </p>
              </div>
              <UButton v-if="activity.wrong.length" :label="`Match ${activity.wrong.length} page${activity.wrong.length === 1 ? '' : 's'}`" icon="i-lucide-check-check" :loading="matching" @click="matchActive" />
            </div>
          </template>
          <div v-if="activity.wrong.length" class="px-4 py-2">
            <UButton color="neutral" variant="link" size="xs" :label="showWrong ? 'Hide the list' : 'Show which pages'" class="px-0" @click="showWrong = !showWrong" />
          </div>
          <ul v-if="showWrong && activity.wrong.length" class="divide-y divide-default max-h-72 overflow-y-auto border-t border-default">
            <li v-for="w in activity.wrong" :key="w.pageId" class="px-4 py-2 flex items-center gap-2 text-sm">
              <span class="font-mono text-xs text-muted w-8 shrink-0">#{{ w.number }}</span>
              <span class="flex-1 truncate">{{ w.pageTitle }}</span>
              <span class="text-muted">{{ w.now || 'blank' }} → <span class="text-highlighted">{{ w.want }}</span></span>
            </li>
          </ul>
        </UCard>

        <UCard v-if="spare.length && data.ready" :ui="{ body: 'p-0 sm:p-0' }" class="max-w-3xl shrink-0">
          <template #header>
            <h2 class="font-semibold">
              Client Hub pages no matter uses
            </h2>
            <p class="text-sm text-muted">
              Left alone. Pick one for a matter with the pencil above if it belongs to it.
            </p>
          </template>
          <ul class="divide-y divide-default max-h-72 overflow-y-auto">
            <li v-for="p in spare" :key="p.id" class="px-4 py-2 flex items-center gap-2 text-sm">
              <span class="flex-1 truncate">{{ p.title }}</span>
              <UButton color="neutral" variant="link" size="xs" label="Open in Notion" trailing-icon="i-lucide-external-link" :to="p.url" target="_blank" />
            </li>
          </ul>
        </UCard>
      </template>

      <UModal v-model:open="editOpen" :title="editing ? `${editing.clientName}` : ''" :description="editing ? `#${editing.number} · ${editing.title}` : ''">
        <template #body>
          <form class="space-y-4" @submit.prevent="applyEdit">
            <UFormField label="Notion name" help="The short name for this matter's page and tag. A client's first or general matter uses the plain client name; others use &quot;Client - Matter&quot;.">
              <UInput v-model="form.notionName" class="w-full" maxlength="200" />
            </UFormField>
            <UFormField label="Client Hub page" help="The page holding this matter's notes. Pages already used by another matter cannot be picked.">
              <div class="flex gap-2">
                <USelectMenu v-model="form.notionPageId" :items="pageItems" value-key="value" placeholder="None yet" class="flex-1 min-w-0" />
                <UButton v-if="form.notionPageId" color="neutral" variant="ghost" icon="i-lucide-x" aria-label="Clear the page" @click="form.notionPageId = undefined" />
              </div>
            </UFormField>
            <UFormField label="Task tag today" help="The tag these tasks carry in ASJTasks right now. Leave empty when it is the same as the Notion name.">
              <div class="flex gap-2">
                <USelectMenu v-model="form.notionTag" :items="tags" placeholder="Same as the name" class="flex-1 min-w-0" />
                <UButton v-if="form.notionTag" color="neutral" variant="ghost" icon="i-lucide-x" aria-label="Clear the tag" @click="form.notionTag = undefined" />
              </div>
            </UFormField>
            <div class="flex justify-between gap-2">
              <UButton color="error" variant="ghost" label="Untie from Notion" @click="clearEdit" />
              <div class="flex gap-2">
                <UButton color="neutral" variant="ghost" label="Cancel" @click="editing = null" />
                <UButton type="submit" label="Done" />
              </div>
            </div>
          </form>
        </template>
      </UModal>

      <UModal v-model:open="pasting" title="Paste the names sheet" description="Fills in names, pages and tags from the sheet you approved." :ui="{ content: 'sm:max-w-2xl' }">
        <template #body>
          <div class="space-y-4">
            <p class="text-sm text-muted">
              In the names sheet, select everything (including the header row), copy, and paste below.
              The columns used are Matter #, Proposed Notion name, Existing Client Hub page and Existing task tag.
              Nothing is saved until you press Save on the list.
            </p>
            <UTextarea v-model="pasted" :rows="8" class="w-full font-mono text-xs" placeholder="Client in app	Matter #	Matter title	Proposed Notion name (page and tag)	Existing Client Hub page	…" />
            <UAlert v-if="pasteError" color="error" variant="subtle" :title="pasteError" />
            <UAlert
              v-if="pasteResult"
              :color="pasteResult.unknownMatters.length || pasteResult.unknownPages.length || pasteResult.unknownTags.length ? 'warning' : 'success'"
              variant="subtle"
              :title="`Filled in ${pasteResult.applied} matter${pasteResult.applied === 1 ? '' : 's'}`"
            >
              <template #description>
                <p v-if="pasteResult.unknownMatters.length">
                  No matter with these numbers: {{ pasteResult.unknownMatters.join(', ') }}.
                </p>
                <p v-if="pasteResult.unknownPages.length">
                  No Client Hub page called: {{ [...new Set(pasteResult.unknownPages)].join('; ') }}.
                </p>
                <p v-if="pasteResult.unknownTags.length">
                  No task tag called: {{ [...new Set(pasteResult.unknownTags)].join('; ') }}.
                </p>
              </template>
            </UAlert>
            <div class="flex justify-end gap-2">
              <UButton color="neutral" variant="ghost" :label="pasteResult ? 'Close' : 'Cancel'" @click="pasting = false" />
              <UButton label="Fill in" :disabled="!pasted.trim()" @click="applyPaste" />
            </div>
          </div>
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
