<script setup lang="ts">
import { formatCents } from '#shared/practice'
import type { PayrollDraft } from '~/components/PayrollRunModal.vue'

/** Reads a payroll report downloaded from Gusto and lists the runs in it, each to review and enter. */
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ review: [draft: PayrollDraft] }>()

type Run = Omit<PayrollDraft, 'provider'> & { alreadyPosted: boolean, bankLinesFound: number }
interface Preview { runs: Run[], columns: Record<string, string>, skipped: { line: number, reason: string }[] }
const file = ref<{ name: string, text: string } | null>(null)
const preview = ref<Preview | null>(null)
const busy = ref(false)
const error = ref('')
watch(open, (on) => {
  if (!on) return
  file.value = null
  preview.value = null
  error.value = ''
})

async function chosen(event: Event) {
  const f = (event.target as HTMLInputElement).files?.[0]
  if (!f) return
  file.value = { name: f.name, text: await f.text() }
  busy.value = true
  error.value = ''
  try {
    preview.value = await $fetch<Preview>('/api/payroll/gusto-preview', { method: 'POST', body: { fileName: f.name, text: file.value.text } })
  }
  catch (e: any) {
    preview.value = null
    error.value = e?.data?.statusMessage || 'Could not read this file'
  }
  finally {
    busy.value = false
  }
}
function review(r: Run) {
  emit('review', { ...r, provider: 'gusto', fileName: file.value?.name ?? null })
}
const sum = (r: Run, k: 'grossCents' | 'netPayCents') => r.employees.reduce((n, e) => n + e[k], 0)
const taxes = (r: Run) => r.employees.reduce((n, e) => n + e.employeeTaxesCents + e.employerTaxesCents, 0)
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string | null) => d ? day.format(new Date(`${d}T00:00:00Z`)) : ''
</script>

<template>
  <UModal v-model:open="open" title="Bring in payroll from Gusto" :ui="{ content: 'sm:max-w-3xl' }">
    <template #description>
      In Gusto, open <strong>Reports</strong>, choose the <strong>Payroll journal</strong> report for the dates you want, and download it as CSV. Each payday in the file becomes one run to review.
    </template>
    <template #body>
      <div class="space-y-4">
        <input type="file" accept=".csv,text/csv,text/plain" aria-label="Gusto payroll report" class="block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-elevated file:px-3 file:py-1.5 file:text-sm file:font-medium" @change="chosen">
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <p v-if="busy" class="text-sm text-muted">
          Reading the file…
        </p>

        <template v-if="preview">
          <ul class="divide-y divide-default rounded-lg border border-default text-sm">
            <li v-for="r in preview.runs" :key="r.checkDate" class="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5">
              <div class="min-w-40">
                <div class="font-medium text-highlighted">
                  Paid {{ date(r.checkDate) }}
                </div>
                <div class="text-xs text-muted">
                  <template v-if="r.periodStart">
                    {{ date(r.periodStart) }} to {{ date(r.periodEnd) }} ·
                  </template>
                  {{ r.employees.length === 1 ? r.employees[0]!.name : `${r.employees.length} people` }}
                </div>
                <div v-if="!r.alreadyPosted && r.bankLinesFound" class="text-xs text-success mt-0.5">
                  <UIcon name="i-lucide-landmark" class="align-text-bottom" /> Found in the bank {{ date(r.debitDate) }}
                </div>
              </div>
              <div class="flex-1 grid grid-cols-3 gap-3 tabular-nums whitespace-nowrap min-w-72">
                <div>
                  <div class="text-xs text-muted">
                    Gross
                  </div>{{ formatCents(sum(r, 'grossCents')) }}
                </div>
                <div>
                  <div class="text-xs text-muted">
                    All taxes
                  </div>{{ formatCents(taxes(r)) }}
                </div>
                <div>
                  <div class="text-xs text-muted">
                    Net pay
                  </div>{{ formatCents(sum(r, 'netPayCents')) }}
                </div>
              </div>
              <UBadge v-if="r.alreadyPosted" color="neutral" variant="subtle" label="Already in the books" />
              <template v-else>
                <UButton size="sm" label="Review" trailing-icon="i-lucide-arrow-right" @click="review(r)" />
              </template>
            </li>
          </ul>
          <p class="text-xs text-muted">
            Read from: <span v-for="(v, k, i) in preview.columns" :key="k">{{ i ? '; ' : '' }}{{ k }} from "{{ v }}"</span>.
          </p>
          <UAlert v-if="preview.skipped.length" color="warning" variant="subtle" :title="`${preview.skipped.length} line${preview.skipped.length === 1 ? '' : 's'} could not be read`" :description="preview.skipped.slice(0, 5).map(s => `Line ${s.line}: ${s.reason}`).join('. ')" />
        </template>
      </div>
    </template>
  </UModal>
</template>
