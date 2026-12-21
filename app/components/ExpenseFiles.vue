<script setup lang="ts">
import { EXPENSE_FILE_MAX_BYTES, type ExpenseFileMeta, type ExpenseScan } from '#shared/expenseFiles'

/**
 * Receipts and vendor invoices on an expense, with Scan to fill the form in.
 * With an owner the file is kept on it at once; without one (a new expense)
 * it waits, and the form sends the files' ids when it saves.
 */
const props = defineProps<{
  owner?: { expenseId?: string, billId?: string } | null
  /** Fills the form from a scan and returns notes to show about it. */
  apply: (r: ExpenseScan) => string[]
  /** Read a first file straight away, for a new expense not filled in yet. */
  autoScan?: boolean
  /** Keep files only, with no Scan (when the expense is not being edited). */
  noScan?: boolean
}>()
const files = defineModel<ExpenseFileMeta[]>({ default: () => [] })
const error = defineModel<string>('error', { default: '' })

const fileInput = ref<HTMLInputElement>()
const uploading = ref(false)
const { data: found } = await useFetch('/api/expense-files/scanner', { key: 'expense-scanner', default: () => ({ ready: false }) })
const scanner = computed(() => ({ ready: !props.noScan && found.value.ready }))
async function upload(list: FileList | null) {
  if (!list?.length) return
  error.value = ''
  uploading.value = true
  try {
    for (const file of Array.from(list)) {
      if (file.size > EXPENSE_FILE_MAX_BYTES) throw new Error(`${file.name} is too large. Use a file under 20 MB.`)
      const body = new FormData()
      body.append('file', file)
      if (props.owner?.expenseId) body.append('expenseId', props.owner.expenseId)
      else if (props.owner?.billId) body.append('billId', props.owner.billId)
      files.value = [...files.value, await $fetch<ExpenseFileMeta>('/api/expense-files', { method: 'POST', body })]
    }
    if (props.autoScan && scanner.value.ready && files.value.length === 1) await scan(files.value[0]!)
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || e?.message || 'Could not attach the file'
  }
  finally {
    uploading.value = false
    if (fileInput.value) fileInput.value.value = ''
  }
}
async function removeFile(f: ExpenseFileMeta) {
  error.value = ''
  try {
    await $fetch(`/api/expense-files/${f.id}` as string, { method: 'DELETE' })
    files.value = files.value.filter(x => x.id !== f.id)
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not remove the file'
  }
}
const sizeOf = (n: number) => n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`

const scanning = ref<string | null>(null)
const scanned = ref<{ fileName: string, notes: string[] } | null>(null)
async function scan(f: ExpenseFileMeta) {
  error.value = ''
  scanned.value = null
  scanning.value = f.id
  try {
    const r = await $fetch<ExpenseScan>(`/api/expense-files/${f.id}/scan`, { method: 'POST' })
    const notes = r.notAnExpense ? ['This does not look like a receipt or an invoice, so check everything.'] : []
    if (r.foreignCurrency && !r.foreignAmount) notes.push(`The total is in ${r.foreignCurrency}. Enter the dollar amount the firm was charged.`)
    notes.push(...props.apply(r))
    if (r.matterReference) notes.push(`Reference on the document: ${r.matterReference}. Check the matter.`)
    scanned.value = { fileName: f.fileName, notes }
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not scan the document'
  }
  finally {
    scanning.value = null
  }
}
</script>

<template>
  <div class="rounded-md border border-dashed border-default p-3 space-y-2">
    <div class="flex items-center gap-2">
      <UIcon name="i-lucide-paperclip" class="size-4 text-muted" />
      <span class="text-sm font-medium flex-1">Receipt or invoice</span>
      <input ref="fileInput" type="file" class="hidden" multiple accept="application/pdf,image/jpeg,image/png,image/webp,.pdf,.jpg,.jpeg,.png,.webp" @change="upload(($event.target as HTMLInputElement).files)">
      <UButton color="neutral" variant="outline" size="xs" icon="i-lucide-upload" :label="files.length ? 'Attach another' : 'Attach a file'" :loading="uploading" @click="fileInput?.click()" />
    </div>
    <p v-if="!files.length" class="text-xs text-muted">
      A PDF or a photo, up to 20 MB.<template v-if="scanner.ready">
        {{ autoScan ? ' It is read and the details below filled in for you to check.' : ' Press Scan to fill in the details below from it.' }}
      </template>
    </p>
    <ul v-else class="space-y-1">
      <li v-for="f in files" :key="f.id" class="flex items-center gap-2 text-sm">
        <UIcon :name="f.contentType === 'application/pdf' ? 'i-lucide-file-text' : 'i-lucide-image'" class="size-4 text-muted shrink-0" />
        <a :href="`/api/expense-files/${f.id}`" target="_blank" rel="noopener" class="text-primary hover:underline truncate min-w-0">{{ f.fileName }}</a>
        <span class="text-xs text-muted shrink-0">{{ sizeOf(f.sizeBytes) }}</span>
        <span class="flex-1" />
        <UButton v-if="scanner.ready" color="neutral" variant="ghost" size="xs" icon="i-lucide-scan-text" label="Scan and fill in" :loading="scanning === f.id" :disabled="!!scanning" @click="scan(f)" />
        <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-x" :aria-label="`Remove ${f.fileName}`" @click="removeFile(f)" />
      </li>
    </ul>
    <UAlert v-if="scanned" color="info" variant="subtle" icon="i-lucide-sparkles" :title="`Filled in from ${scanned.fileName}. Check each field before saving.`" :close="true" @update:open="scanned = null">
      <template v-if="scanned.notes.length" #description>
        <ul class="list-disc ml-4 space-y-0.5">
          <li v-for="n in scanned.notes" :key="n">
            {{ n }}
          </li>
        </ul>
      </template>
    </UAlert>
    <p v-if="scanning" class="text-xs text-muted">
      Reading the document. This takes a few seconds.
    </p>
  </div>
</template>
