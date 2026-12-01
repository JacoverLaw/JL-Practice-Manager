<script setup lang="ts">
/** Notes on a matter's file. `compact` shows the pinned and latest few. */
const props = defineProps<{ matterId: string, compact?: boolean }>()
const emit = defineEmits<{ changed: [], all: [] }>()
const toast = useToast()

// Exposed before the first await, or the parent never receives it.
defineExpose({ refresh: () => refresh(), add: () => start(null) })

interface Note { id: string, notedOn: string, subject: string, body: string, pinned: boolean, author: string | null, createdAt: string, updatedAt: string }
const { data, refresh } = await useFetch<{ rows: Note[] }>(() => `/api/matters/${props.matterId}/notes`)
const notes = computed(() => data.value?.rows ?? [])
const shown = computed(() => props.compact ? notes.value.slice(0, 3) : notes.value)

const editing = ref<Note | 'new' | null>(null)
const open = computed({ get: () => !!editing.value, set: (v) => { if (!v) editing.value = null } })
const form = reactive({ notedOn: '', subject: '', body: '', pinned: false })
const saving = ref(false)
function start(n: Note | null) {
  Object.assign(form, n ? { notedOn: n.notedOn, subject: n.subject, body: n.body, pinned: n.pinned } : { notedOn: today(), subject: '', body: '', pinned: false })
  editing.value = n ?? 'new'
}
const fail = (e: any) => toast.add({ title: e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save', color: 'error' })
async function done(title: string) {
  await refresh()
  emit('changed')
  toast.add({ title, color: 'success' })
}
async function save() {
  if (!form.body.trim()) return
  saving.value = true
  try {
    const n = editing.value
    if (n && n !== 'new') await $fetch(`/api/matters/${props.matterId}/notes/${n.id}`, { method: 'PATCH', body: form })
    else await $fetch(`/api/matters/${props.matterId}/notes`, { method: 'POST', body: form })
    editing.value = null
    await done('Note saved')
  }
  catch (e) {
    fail(e)
  }
  finally {
    saving.value = false
  }
}
async function pin(n: Note) {
  try {
    await $fetch(`/api/matters/${props.matterId}/notes/${n.id}`, { method: 'PATCH', body: { pinned: !n.pinned } })
    await done(n.pinned ? 'Note unpinned' : 'Note pinned')
  }
  catch (e) {
    fail(e)
  }
}
const removing = ref<Note | null>(null)
const removeOpen = computed({ get: () => !!removing.value, set: (v) => { if (!v) removing.value = null } })
async function remove() {
  if (!removing.value) return
  try {
    await $fetch(`/api/matters/${props.matterId}/notes/${removing.value.id}`, { method: 'DELETE' })
    removing.value = null
    await done('Note deleted')
  }
  catch (e) {
    fail(e)
  }
}
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const date = (d: string) => day.format(new Date(`${d}T00:00:00Z`))
</script>

<template>
  <div>
    <div v-if="!compact" class="flex justify-end mb-3">
      <UButton icon="i-lucide-plus" label="Add note" @click="start(null)" />
    </div>
    <ul v-if="shown.length" class="space-y-3">
      <li v-for="n in shown" :key="n.id" class="rounded-lg border border-default px-4 py-3" :class="n.pinned ? 'bg-warning/5 border-warning/30' : ''">
        <div class="flex items-start gap-2">
          <div class="flex-1 min-w-0">
            <div class="flex flex-wrap items-center gap-x-2 text-sm">
              <UIcon v-if="n.pinned" name="i-lucide-pin" class="size-3.5 text-warning" />
              <span v-if="n.subject" class="font-medium text-highlighted">{{ n.subject }}</span>
              <span class="text-muted">{{ date(n.notedOn) }}<span v-if="n.author"> · {{ n.author }}</span></span>
            </div>
            <p class="text-sm whitespace-pre-line mt-1" :class="compact ? 'line-clamp-3' : ''">
              {{ n.body }}
            </p>
          </div>
          <UButton color="neutral" variant="ghost" size="xs" :icon="n.pinned ? 'i-lucide-pin-off' : 'i-lucide-pin'" :aria-label="n.pinned ? 'Unpin note' : 'Pin note'" @click="pin(n)" />
          <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-pencil" aria-label="Edit note" @click="start(n)" />
          <UButton v-if="!compact" color="neutral" variant="ghost" size="xs" icon="i-lucide-trash-2" aria-label="Delete note" @click="removing = n" />
        </div>
      </li>
    </ul>
    <p v-else class="text-sm text-muted py-4">
      No notes yet. Use notes for calls, decisions and anything worth remembering about this matter.
    </p>
    <UButton v-if="compact && notes.length > shown.length" color="neutral" variant="link" class="px-0 mt-2" :label="`See all ${notes.length} notes`" trailing-icon="i-lucide-arrow-right" @click="$emit('all')" />

    <UModal v-model:open="open" :title="editing === 'new' ? 'Add note' : 'Edit note'" description="Kept on this matter's file.">
      <template #body>
        <form class="space-y-4" @submit.prevent="save">
          <div class="grid sm:grid-cols-3 gap-3">
            <UFormField label="Date">
              <UInput v-model="form.notedOn" type="date" class="w-full" />
            </UFormField>
            <UFormField label="Subject" hint="Optional" class="sm:col-span-2">
              <UInput v-model="form.subject" placeholder="e.g. Call with client" class="w-full" />
            </UFormField>
          </div>
          <UFormField label="Note" required>
            <UTextarea v-model="form.body" :rows="6" autoresize autofocus class="w-full" />
          </UFormField>
          <UCheckbox v-model="form.pinned" label="Pin to the top of this matter" />
          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" label="Cancel" @click="editing = null" />
            <UButton type="submit" label="Save note" :loading="saving" :disabled="!form.body.trim()" />
          </div>
        </form>
      </template>
    </UModal>

    <UModal v-model:open="removeOpen" title="Delete this note?" description="It is removed from the matter. The audit log keeps a record of it.">
      <template #body>
        <div class="flex justify-end gap-2">
          <UButton color="neutral" variant="ghost" label="Keep it" @click="removing = null" />
          <UButton color="error" label="Delete note" @click="remove" />
        </div>
      </template>
    </UModal>
  </div>
</template>
