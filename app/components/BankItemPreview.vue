<script setup lang="ts">
import { formatCents } from '#shared/practice'
import type { BankPreview } from '#shared/bank'

/**
 * A window with the details of an invoice, vendor expense, matter cost or
 * books entry, opened from the Bank tab's panel so it can be checked before
 * it is ticked. Read only; "Open" goes to the full record.
 */
const target = defineModel<{ kind: BankPreview['kind'], id: string } | null>('target', { default: null })
const open = computed({ get: () => !!target.value, set: (v) => { if (!v) target.value = null } })

const data = ref<BankPreview | null>(null)
const loading = ref(false)
const error = ref('')
watch(target, async (t) => {
  data.value = null
  error.value = ''
  if (!t) return
  loading.value = true
  try {
    const res = await $fetch<BankPreview>('/api/bank/preview', { query: t })
    if (target.value === t) data.value = res
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not load the details'
  }
  finally {
    loading.value = false
  }
}, { immediate: true })

const shownFile = ref<string | null>(null)
watch(data, (d) => {
  // Pictures are shown here. Kept files are served sandboxed, which stops a browser showing a PDF inside a
  // page, so a PDF receipt opens in its own tab instead.
  shownFile.value = d?.files.find(f => f.contentType.startsWith('image/'))?.id ?? null
})
const file = computed(() => data.value?.files.find(f => f.id === shownFile.value) ?? null)
const KIND: Record<BankPreview['kind'], string> = { invoice: 'Invoice', bill: 'Vendor expense', cost: 'Cost on a matter', entry: 'In the books' }
const wide = computed(() => !!(data.value?.pdfUrl || file.value))
</script>

<template>
  <UModal v-model:open="open" :title="data?.title ?? 'Details'" :description="data?.subtitle || undefined" :ui="{ content: wide ? 'sm:max-w-6xl' : 'sm:max-w-3xl', body: 'p-0 sm:p-0' }">
    <template #body>
      <div v-if="loading" class="flex items-center justify-center gap-2 py-16 text-sm text-muted">
        <UIcon name="i-lucide-loader-circle" class="animate-spin" /> Loading
      </div>
      <UAlert v-else-if="error" color="error" variant="subtle" :title="error" class="m-4" />
      <div v-else-if="data" class="grid" :class="wide ? 'lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]' : ''">
        <div class="p-4 space-y-5 min-w-0">
          <div class="flex items-center gap-2">
            <UBadge color="neutral" variant="subtle" :label="KIND[data.kind]" />
            <span class="flex-1" />
            <span class="text-2xl font-semibold text-highlighted">{{ formatCents(data.amountCents) }}</span>
          </div>
          <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-1.5 text-sm">
            <template v-for="f in data.facts" :key="f.label">
              <dt class="text-muted">
                {{ f.label }}
              </dt>
              <dd class="min-w-0 break-words" :class="f.strong ? 'font-semibold text-highlighted' : ''">
                {{ f.value }}
              </dd>
            </template>
          </dl>
          <div v-for="t in data.tables" :key="t.title" class="space-y-1.5">
            <h3 class="text-sm font-semibold text-highlighted">
              {{ t.title }}
            </h3>
            <div class="rounded-md border border-default overflow-x-auto">
              <table class="w-full text-sm">
                <thead class="bg-elevated/50 text-muted">
                  <tr>
                    <th v-for="(c, i) in t.columns" :key="c" class="px-2.5 py-1.5 font-medium" :class="i === t.columns.length - 1 || c === 'Credit' || c === 'Debit' || c === 'Hours' ? 'text-right' : 'text-left'">
                      {{ c }}
                    </th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-default">
                  <tr v-for="(r, ri) in t.rows" :key="ri">
                    <td v-for="(v, i) in r" :key="i" class="px-2.5 py-1.5 align-top" :class="i === r.length - 1 || t.columns[i] === 'Credit' || t.columns[i] === 'Debit' || t.columns[i] === 'Hours' ? 'text-right tabular-nums whitespace-nowrap' : ''">
                      {{ v }}
                    </td>
                  </tr>
                  <tr v-if="!t.rows.length">
                    <td :colspan="t.columns.length" class="px-2.5 py-2 text-muted">
                      None
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          <div v-if="data.files.length" class="space-y-1.5">
            <h3 class="text-sm font-semibold text-highlighted">
              Files
            </h3>
            <div class="flex flex-wrap gap-2">
              <template v-for="f in data.files" :key="f.id">
                <UButton v-if="f.contentType.startsWith('image/')" size="xs" :color="f.id === shownFile ? 'primary' : 'neutral'" variant="subtle" icon="i-lucide-image" :label="f.fileName" @click="shownFile = f.id" />
                <UButton v-else size="xs" color="neutral" variant="subtle" icon="i-lucide-file-text" trailing-icon="i-lucide-external-link" :label="f.fileName" :to="`/api/expense-files/${f.id}`" target="_blank" external />
              </template>
            </div>
          </div>
          <div class="flex items-center gap-2 pt-1">
            <UButton v-if="data.openUrl" :to="data.openUrl" target="_blank" color="neutral" variant="outline" size="sm" icon="i-lucide-external-link" label="Open in a new tab" />
            <span class="flex-1" />
            <UButton size="sm" color="neutral" variant="ghost" label="Close" @click="open = false" />
          </div>
        </div>
        <div v-if="wide" class="min-h-[60vh] border-t lg:border-t-0 lg:border-l border-default bg-elevated/40">
          <img v-if="file" :src="`/api/expense-files/${file.id}`" :alt="file.fileName" class="w-full h-full max-h-[80vh] object-contain">
          <iframe v-else :src="data.pdfUrl!" :title="data.title" class="w-full h-[75vh]" />
        </div>
      </div>
    </template>
  </UModal>
</template>
