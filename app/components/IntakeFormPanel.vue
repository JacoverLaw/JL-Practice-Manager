<script setup lang="ts">
import type { IntakeFormState } from '#shared/intakeSources'

/**
 * The Google Form prospects fill in: connect it by pasting its link, then see
 * new responses and turn each into a prospect (Claude fills in the form) or
 * dismiss it. Read when the Intake page opens; nothing runs in the background.
 */

const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ state: IntakeFormState | null }>()
const st = computed(() => props.state)
const connected = computed(() => props.state?.form ?? null)
const emit = defineEmits<{ use: [responseId: string], changed: [] }>()
const toast = useToast()

const link = ref('')
const saving = ref(false)
const changing = ref(false)
const expanded = ref<string | null>(null)
const errMsg = (e: any, fallback: string) => e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || fallback

async function connect(value: string | null) {
  saving.value = true
  try {
    await $fetch('/api/intake-sources/form', { method: 'PUT', body: { link: value } })
    link.value = ''
    changing.value = false
    emit('changed')
    toast.add({ title: value ? 'Intake form connected' : 'Intake form disconnected', color: 'success' })
  }
  catch (e: any) {
    toast.add({ title: errMsg(e, 'Could not connect the form'), color: 'error' })
  }
  finally {
    saving.value = false
  }
}

async function dismiss(id: string) {
  try {
    await $fetch('/api/intake-sources/form-dismiss', { method: 'POST', body: { responseId: id } })
    emit('changed')
    toast.add({
      title: 'Response hidden',
      color: 'neutral',
      actions: [{ label: 'Undo', onClick: async () => { await $fetch('/api/intake-sources/form-dismiss', { method: 'POST', body: { responseId: id, undo: true } }); emit('changed') } }]
    })
  }
  catch (e: any) {
    toast.add({ title: errMsg(e, 'Could not hide it'), color: 'error' })
  }
}

const when = (iso: string) => iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''
</script>

<template>
  <USlideover v-model:open="open" title="Intake form" :description="props.state?.form ? props.state.form.title : 'Connect the Google Form prospects fill in'" :ui="{ content: 'sm:max-w-xl' }">
    <template #body>
      <div class="space-y-4">
        <template v-if="!props.state?.form || changing">
          <p class="text-sm text-muted">
            Open your intake form in Google Forms and copy the address of the editing page (it ends in <code>/edit</code>). The app reads its responses with your Google connection; it never changes the form.
          </p>
          <UAlert v-if="props.state && !props.state.canRead" color="warning" variant="subtle" icon="i-lucide-triangle-alert" title="Google is connected without Drive" description="Forms are read with the Drive permission. Under Settings, Integrations, choose Connect again and tick Drive. Turn on the Google Forms API in the Google Cloud project too." />
          <form class="flex gap-2" @submit.prevent="connect(link)">
            <UInput v-model="link" placeholder="https://docs.google.com/forms/d/…/edit" class="flex-1" />
            <UButton type="submit" label="Connect" :loading="saving" :disabled="!link.trim()" />
          </form>
          <UButton v-if="changing" color="neutral" variant="ghost" size="sm" label="Cancel" @click="changing = false" />
        </template>

        <template v-else-if="st && connected">
          <div class="flex flex-wrap items-center gap-2 text-sm">
            <UButton :to="connected.url" target="_blank" color="neutral" variant="outline" size="sm" icon="i-lucide-external-link" label="Open in Google Forms" />
            <UButton color="neutral" variant="ghost" size="sm" label="Change form" @click="changing = true" />
            <UButton color="neutral" variant="ghost" size="sm" label="Disconnect" :loading="saving" @click="connect(null)" />
          </div>
          <UAlert v-if="st.error" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="st.error" />
          <p v-else-if="!st.responses.length" class="text-sm text-muted py-6 text-center">
            No new responses. Responses already made into a prospect, or hidden, are not shown.
          </p>
          <div v-for="r in st.responses" :key="r.id" class="rounded-lg border border-default p-3 space-y-2">
            <div class="flex items-baseline justify-between gap-2">
              <div class="font-medium text-sm">
                {{ r.name || r.email || 'Response' }}
              </div>
              <span class="text-xs text-muted">{{ when(r.submittedAt) }}</span>
            </div>
            <div v-if="r.email && r.name" class="text-xs text-muted">
              {{ r.email }}
            </div>
            <dl class="text-sm space-y-1" :class="expanded === r.id ? '' : 'line-clamp-4'">
              <div v-for="(a, n) in r.answers" :key="n">
                <dt class="text-xs text-muted inline">{{ a.question }}:</dt>
                <dd class="inline ml-1">{{ a.answer }}</dd>
              </div>
            </dl>
            <div class="flex items-center gap-2">
              <UButton size="sm" icon="i-lucide-user-plus" label="Add as prospect" @click="emit('use', r.id)" />
              <UButton size="sm" color="neutral" variant="ghost" :label="expanded === r.id ? 'Less' : 'All answers'" @click="expanded = expanded === r.id ? null : r.id" />
              <UButton size="sm" color="neutral" variant="ghost" label="Hide" class="ml-auto" @click="dismiss(r.id)" />
            </div>
          </div>
        </template>
      </div>
    </template>
  </USlideover>
</template>
