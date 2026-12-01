<script setup lang="ts">
import type { ImportSummary } from '~~/server/utils/clioImport'

/** Copy contacts and matters from Clio: look first, then import. */
const toast = useToast()
const { data: status, refresh } = await useFetch('/api/clio/import')

const preview = ref<ImportSummary | null>(null)
const busy = ref<'preview' | 'run' | null>(null)
const error = ref('')

const message = (e: any, fallback: string) => {
  const detail = e?.data?.data?.clioMessage
  return [e?.data?.statusMessage || fallback, detail].filter(Boolean).join(': ')
}

async function look() {
  busy.value = 'preview'
  error.value = ''
  try {
    preview.value = await $fetch<ImportSummary>('/api/clio/import/preview', { method: 'POST' })
  }
  catch (e: any) {
    error.value = message(e, 'Could not read from Clio')
  }
  finally {
    busy.value = null
  }
}

async function run() {
  busy.value = 'run'
  error.value = ''
  try {
    const done = await $fetch<{ summary: ImportSummary }>('/api/clio/import/run', { method: 'POST' })
    preview.value = null
    await refresh()
    const s = done.summary
    toast.add({
      title: 'Import finished',
      description: `${s.contacts.create} contacts and ${s.matters.create} matters added.`,
      color: 'success'
    })
  }
  catch (e: any) {
    error.value = message(e, 'The import did not finish, and nothing was saved')
  }
  finally {
    busy.value = null
  }
}

const willChange = computed(() => {
  const s = preview.value
  if (!s) return 0
  return s.contacts.create + s.contacts.link + s.contacts.update + s.matters.create + s.matters.update + s.parties.add
})
const rows = computed(() => {
  const s = preview.value
  if (!s) return []
  return [
    { label: 'Contacts', inClio: s.contacts.inClio, add: s.contacts.create, match: s.contacts.link, update: s.contacts.update, same: s.contacts.unchanged, skip: s.contacts.skip },
    { label: 'Matters', inClio: s.matters.inClio, add: s.matters.create, match: 0, update: s.matters.update, same: s.matters.unchanged, skip: s.matters.skip }
  ]
})
const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
</script>

<template>
  <UCard class="max-w-2xl">
    <template #header>
      <h2 class="font-semibold">
        Copy contacts and matters from Clio
      </h2>
      <p class="text-sm text-muted">
        Look first to see what would come across. Nothing is saved until you press Import, and nothing in Clio is changed.
      </p>
    </template>

    <div class="space-y-4">
      <p v-if="status?.last" class="text-sm">
        Last import {{ when.format(new Date(status.last.at)) }}:
        {{ status.last.summary.contacts.create }} contacts and {{ status.last.summary.matters.create }} matters added,
        {{ status.last.summary.contacts.update + status.last.summary.matters.update }} refreshed.
      </p>

      <UAlert v-if="error" color="error" variant="subtle" :title="error" />

      <template v-if="preview">
        <div class="overflow-x-auto rounded-lg border border-default">
          <table class="w-full text-sm">
            <thead class="bg-elevated/50 text-muted">
              <tr>
                <th class="px-3 py-2 text-left font-medium" />
                <th class="px-3 py-2 text-right font-medium">
                  In Clio
                </th>
                <th class="px-3 py-2 text-right font-medium">
                  To add
                </th>
                <th class="px-3 py-2 text-right font-medium">
                  Matched by name
                </th>
                <th class="px-3 py-2 text-right font-medium">
                  To refresh
                </th>
                <th class="px-3 py-2 text-right font-medium">
                  Already current
                </th>
                <th class="px-3 py-2 text-right font-medium">
                  Left out
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-for="r in rows" :key="r.label">
                <td class="px-3 py-2 font-medium">
                  {{ r.label }}
                </td>
                <td class="px-3 py-2 text-right tabular-nums">
                  {{ r.inClio }}
                </td>
                <td class="px-3 py-2 text-right tabular-nums font-medium text-highlighted">
                  {{ r.add }}
                </td>
                <td class="px-3 py-2 text-right tabular-nums">
                  {{ r.match }}
                </td>
                <td class="px-3 py-2 text-right tabular-nums">
                  {{ r.update }}
                </td>
                <td class="px-3 py-2 text-right tabular-nums">
                  {{ r.same }}
                </td>
                <td class="px-3 py-2 text-right tabular-nums" :class="r.skip ? 'text-warning' : ''">
                  {{ r.skip }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="preview.parties.add" class="text-sm text-muted">
          {{ preview.parties.add }} related contacts will be attached to their matters.
        </p>

        <UAlert
          v-for="n in preview.notes"
          :key="n"
          color="warning"
          variant="subtle"
          icon="i-lucide-info"
          :title="n"
        />

        <div v-if="preview.samples.matters.length">
          <h3 class="text-sm font-medium mb-1">
            First matters to add
          </h3>
          <ul class="text-sm divide-y divide-default rounded-lg border border-default">
            <li v-for="m in preview.samples.matters" :key="m.number" class="flex items-center gap-3 px-3 py-1.5">
              <span class="font-mono text-xs text-muted shrink-0">{{ m.number }}</span>
              <span class="flex-1 truncate">{{ m.title }}</span>
              <span class="text-muted truncate max-w-40">{{ m.client }}</span>
              <UBadge color="neutral" variant="subtle" size="sm" :label="m.status" />
            </li>
          </ul>
        </div>
        <div v-if="preview.samples.contacts.length">
          <h3 class="text-sm font-medium mb-1">
            First contacts to add
          </h3>
          <ul class="text-sm divide-y divide-default rounded-lg border border-default">
            <li v-for="c in preview.samples.contacts" :key="c.name + c.email" class="flex items-center gap-3 px-3 py-1.5">
              <UIcon :name="c.type === 'company' ? 'i-lucide-building-2' : 'i-lucide-user'" class="size-4 text-muted shrink-0" />
              <span class="flex-1 truncate">{{ c.name }}<span v-if="c.company" class="text-muted"> · {{ c.company }}</span></span>
              <span class="text-muted truncate max-w-56">{{ c.email }}</span>
            </li>
          </ul>
        </div>

        <UCollapsible v-if="preview.problemCount">
          <UButton color="warning" variant="link" class="px-0" trailing-icon="i-lucide-chevron-down" :label="`${preview.problemCount} left out. Show why`" />
          <template #content>
            <ul class="mt-2 text-sm space-y-1">
              <li v-for="(p, i) in preview.problems" :key="i">
                <span class="font-medium">{{ p.label }}</span>
                <span class="text-muted"> · {{ p.reason }}</span>
              </li>
              <li v-if="preview.problemCount > preview.problems.length" class="text-muted">
                and {{ preview.problemCount - preview.problems.length }} more.
              </li>
            </ul>
          </template>
        </UCollapsible>
      </template>

      <div class="flex flex-wrap gap-2">
        <UButton
          :color="preview ? 'neutral' : 'primary'"
          :variant="preview ? 'outline' : 'solid'"
          icon="i-lucide-eye"
          :label="preview ? 'Look again' : 'Look at what would be imported'"
          :loading="busy === 'preview'"
          :disabled="busy === 'run'"
          @click="look"
        />
        <UButton
          v-if="preview && willChange"
          icon="i-lucide-download"
          :label="`Import ${preview.contacts.create} contacts and ${preview.matters.create} matters`"
          :loading="busy === 'run'"
          :disabled="busy === 'preview'"
          @click="run"
        />
        <span v-else-if="preview" class="self-center text-sm text-muted">Everything in Clio is already here.</span>
      </div>
      <p v-if="busy" class="text-xs text-muted">
        Reading from Clio. A large account can take a minute or two.
      </p>
    </div>
  </UCard>
</template>
