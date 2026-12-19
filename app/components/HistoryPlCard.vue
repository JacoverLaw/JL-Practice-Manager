<script setup lang="ts">
import { formatCents } from '#shared/practice'

/**
 * Brings in a past year's profit and loss, by month, from a file exported from
 * Clio Accounting, for comparisons on the profit and loss report. Shows what
 * was read and which account each line goes under before anything is saved.
 */
defineProps<{ n: number }>()

interface Saved { year: number, lines: number, incomeCents: number, expenseCents: number, unmatched: number, source: string, importedAt: string }
interface Account { id: string, code: string, name: string, type: string }
interface Line { name: string, kind: 'income' | 'expense', cents: number[], accountId: string | null }
interface Preview {
  year: number
  months: number[]
  lines: Line[]
  skipped: { row: number, name: string, reason: string }[]
  fileTotals: { incomeCents: number | null, expenseCents: number | null }
  accounts: Account[]
  alreadySaved: Saved | null
}

const toast = useToast()
const { user } = useUserSession()
const isOwner = computed(() => user.value?.role === 'owner')
const { data: saved, refresh } = await useFetch<Saved[]>('/api/cutover/history', { default: () => [] })

const file = ref<{ name: string, text: string } | null>(null)
const preview = ref<Preview | null>(null)
const busy = ref(false)
const error = ref('')

async function chosen(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0]
  preview.value = null
  error.value = ''
  if (!f) return
  if (/\.xlsx?$/i.test(f.name)) {
    error.value = 'That is an Excel file. Open it in Excel or Numbers and save it as CSV, then choose the CSV here.'
    return
  }
  file.value = { name: f.name, text: await f.text() }
  busy.value = true
  try {
    preview.value = await $fetch<Preview>('/api/cutover/history/preview', { method: 'POST', body: { text: file.value.text } })
  }
  catch (err: any) {
    error.value = err?.data?.statusMessage || 'The file could not be read.'
  }
  finally {
    busy.value = false
  }
}

const total = (l: { cents: number[] }) => l.cents.reduce((n, c) => n + c, 0)
const sumKind = (kind: 'income' | 'expense') => (preview.value?.lines ?? []).filter(l => l.kind === kind).reduce((n, l) => n + total(l), 0)
const ownName = '__own__'
const options = (kind: string) => [
  { label: 'Show under its own name', value: ownName },
  ...(preview.value?.accounts ?? []).filter(a => a.type === kind).map(a => ({ label: `${a.code} ${a.name}`, value: a.id }))
]
const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const monthsRead = computed(() => {
  const m = preview.value?.months ?? []
  return m.length === 12 ? 'all twelve months' : m.map(x => monthNames[x - 1]).join(', ')
})
/** The file's own totals, where it had them, against what was read. */
const checks = computed(() => {
  const p = preview.value
  if (!p) return []
  return (['income', 'expense'] as const).flatMap((kind) => {
    const theirs = kind === 'income' ? p.fileTotals.incomeCents : p.fileTotals.expenseCents
    if (theirs == null) return []
    return [{ kind, theirs, ours: sumKind(kind), same: theirs === sumKind(kind) }]
  })
})

async function save() {
  if (!preview.value || !file.value) return
  busy.value = true
  error.value = ''
  try {
    await $fetch('/api/cutover/history', {
      method: 'PUT',
      body: {
        year: preview.value.year,
        source: file.value.name,
        lines: preview.value.lines.map(l => ({ name: l.name, kind: l.kind, accountId: l.accountId === ownName ? null : l.accountId, cents: l.cents }))
      }
    })
    toast.add({ title: `${preview.value.year} figures saved for comparison`, color: 'success' })
    preview.value = null
    file.value = null
    await refresh()
  }
  catch (err: any) {
    error.value = err?.data?.statusMessage || 'That did not work. Nothing was saved.'
  }
  finally {
    busy.value = false
  }
}

async function remove(year: number) {
  busy.value = true
  try {
    await $fetch(`/api/cutover/history/${year}`, { method: 'DELETE' })
    await refresh()
    toast.add({ title: `${year} figures removed`, color: 'success' })
  }
  finally {
    busy.value = false
  }
}
const when = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' })
</script>

<template>
  <CutoverStep :n="n" title="Bring in 2026 profit and loss for comparisons" :done="saved.some(y => y.year === 2026) || undefined">
    <p>
      In Clio Accounting, run the 2026 Profit and Loss with one column per month and export it as CSV. It is saved apart from the books, only so the profit and loss report here can show a year earlier. You can bring it in again later; the new file replaces the old.
    </p>
    <ul v-if="saved.length" class="space-y-1">
      <li v-for="y in saved" :key="y.year" class="flex flex-wrap items-center gap-2" data-testid="history-year">
        <UIcon name="i-lucide-file-spreadsheet" class="size-4 text-muted" />
        <span class="font-medium">{{ y.year }}</span>
        <span class="text-muted">income {{ formatCents(y.incomeCents) }}, expenses {{ formatCents(y.expenseCents) }}, {{ y.lines }} lines<template v-if="y.unmatched">, {{ y.unmatched }} under their own name</template> · {{ y.source || 'file' }}, {{ when.format(new Date(y.importedAt)) }}</span>
        <UButton v-if="isOwner" size="xs" color="neutral" variant="ghost" icon="i-lucide-trash-2" :aria-label="`Remove ${y.year}`" :disabled="busy" @click="remove(y.year)" />
      </li>
    </ul>

    <div v-if="isOwner" class="pt-1">
      <input type="file" accept=".csv,text/csv,text/plain,.xlsx,.xls" aria-label="Profit and loss file" class="block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-elevated file:px-3 file:py-1.5 file:text-sm file:font-medium" @change="chosen">
    </div>
    <UAlert v-if="error" color="error" variant="subtle" :title="error" />

    <div v-if="preview" class="space-y-3 rounded-md border border-default p-3" data-testid="history-preview">
      <p>
        Read <strong>{{ preview.year }}</strong>, {{ monthsRead }}: {{ preview.lines.length }} lines, income {{ formatCents(sumKind('income')) }}, expenses {{ formatCents(sumKind('expense')) }}.
        <template v-if="preview.alreadySaved">
          This replaces the {{ preview.year }} figures saved {{ when.format(new Date(preview.alreadySaved.importedAt)) }}.
        </template>
      </p>
      <p v-for="c in checks" :key="c.kind" :class="c.same ? 'text-success' : 'text-warning'">
        {{ c.kind === 'income' ? 'Income' : 'Expenses' }}: the file's total is {{ formatCents(c.theirs) }}{{ c.same ? ', the same as what was read.' : `, but the lines read add up to ${formatCents(c.ours)}. Check the lines below before saving.` }}
      </p>
      <table class="w-full text-sm">
        <thead class="text-xs text-muted">
          <tr>
            <th class="py-1 text-left font-medium">
              Line in the file
            </th>
            <th class="py-1 text-right font-medium">
              Year
            </th>
            <th class="py-1 pl-3 text-left font-medium">
              Shown under
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(l, i) in preview.lines" :key="i" class="border-t border-default">
            <td class="py-1.5">
              {{ l.name }} <span class="text-xs text-muted">{{ l.kind }}</span>
            </td>
            <td class="py-1.5 text-right tabular-nums">
              {{ formatCents(total(l)) }}
            </td>
            <td class="py-1.5 pl-3">
              <USelect
                :model-value="l.accountId ?? ownName"
                :items="options(l.kind)"
                size="sm"
                class="w-64"
                @update:model-value="(v: string) => l.accountId = v === ownName ? null : v"
              />
            </td>
          </tr>
        </tbody>
      </table>
      <details v-if="preview.skipped.length" class="text-muted">
        <summary class="cursor-pointer">
          {{ preview.skipped.length }} rows left out
        </summary>
        <ul class="mt-1 space-y-0.5">
          <li v-for="s in preview.skipped" :key="s.row">
            Row {{ s.row }}, {{ s.name }}: {{ s.reason }}
          </li>
        </ul>
      </details>
      <div class="flex gap-2">
        <UButton :label="`Save ${preview.year} for comparison`" :loading="busy" @click="save" />
        <UButton color="neutral" variant="ghost" label="Cancel" @click="preview = null" />
      </div>
    </div>
  </CutoverStep>
</template>
