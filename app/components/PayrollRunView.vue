<script setup lang="ts">
import { formatCents } from '#shared/practice'

/** A payroll run already in the books: its parts, who was paid, its entry, and whether the bank shows its withdrawals. */
const props = defineProps<{ runId: string | null }>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ done: [message: string] }>()

interface Run {
  id: string, status: string, checkDate: string, debitDate: string, periodStart: string | null, periodEnd: string | null, bank: string, provider: string, fileName: string | null, memo: string | null, voidReason: string | null
  grossCents: number, employeeTaxesCents: number, deductionsCents: number, reimbursementsCents: number, netPayCents: number, employerTaxesCents: number, employerContributionsCents: number, liabilityCents: number
  people: { name: string, account: string, code: string, grossCents: number, employeeTaxesCents: number, deductionsCents: number, reimbursementsCents: number, netPayCents: number, employerTaxesCents: number, employerContributionsCents: number }[]
  entry: { code: string, account: string, debitCents: number, creditCents: number }[]
  withdrawals: { label: string, amountCents: number, bank: { postedOn: string, description: string } | null }[]
}
const run = ref<Run | null>(null)
const busy = ref(false)
const error = ref('')
const voiding = ref(false)
const reason = ref('')
async function load() {
  if (!props.runId) return
  run.value = null
  error.value = ''
  voiding.value = false
  reason.value = ''
  try {
    run.value = await $fetch<Run>(`/api/payroll/${props.runId}`)
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not open this run'
  }
}
watch(() => [open.value, props.runId], () => open.value && load(), { immediate: true })

async function act(path: 'match' | 'void') {
  if (!run.value) return
  busy.value = true
  error.value = ''
  try {
    const r = await $fetch<{ matched?: number, released?: number }>(`/api/payroll/${run.value.id}/${path}`, { method: 'POST', body: path === 'void' ? { reason: reason.value } : {} })
    if (path === 'void') {
      open.value = false
      emit('done', r.released ? `Payroll run voided. ${r.released} bank line${r.released === 1 ? ' is' : 's are'} back on the Bank tab for review.` : 'Payroll run voided')
    }
    else {
      emit('done', r.matched ? `Matched ${r.matched} bank line${r.matched === 1 ? '' : 's'}` : 'No bank lines for this run yet. Bring in the latest bank file on the Bank tab.')
      await load()
    }
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not do that'
  }
  finally {
    busy.value = false
  }
}
const unmatched = computed(() => run.value?.withdrawals.some(w => !w.bank) ?? false)
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string | null) => d ? day.format(new Date(`${d}T00:00:00Z`)) : ''
</script>

<template>
  <UModal v-model:open="open" :title="run ? `Payroll paid ${date(run.checkDate)}` : 'Payroll run'" :description="run?.periodStart ? `Pay period ${date(run.periodStart)} to ${date(run.periodEnd)}` : undefined" :ui="{ content: 'sm:max-w-3xl' }">
    <template #body>
      <div v-if="run" class="space-y-5 text-sm">
        <UAlert v-if="run.status === 'void'" color="neutral" variant="subtle" icon="i-lucide-ban" :title="`Void: ${run.voidReason}`" />

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div class="rounded-lg border border-default px-3 py-2">
            <div class="text-xs text-muted">
              Gross wages
            </div>
            <div class="font-semibold tabular-nums">
              {{ formatCents(run.grossCents) }}
            </div>
          </div>
          <div class="rounded-lg border border-default px-3 py-2">
            <div class="text-xs text-muted">
              Withheld from pay
            </div>
            <div class="font-semibold tabular-nums">
              {{ formatCents(run.employeeTaxesCents + run.deductionsCents) }}
            </div>
            <div class="text-xs text-muted">
              {{ run.deductionsCents ? `Taxes ${formatCents(run.employeeTaxesCents)}, deductions ${formatCents(run.deductionsCents)}` : `All taxes` }}
            </div>
          </div>
          <div class="rounded-lg border border-default px-3 py-2">
            <div class="text-xs text-muted">
              Net pay
            </div>
            <div class="font-semibold tabular-nums">
              {{ formatCents(run.netPayCents) }}
            </div>
          </div>
          <div class="rounded-lg border border-default px-3 py-2">
            <div class="text-xs text-muted">
              Employer taxes
            </div>
            <div class="font-semibold tabular-nums">
              {{ formatCents(run.employerTaxesCents) }}
            </div>
            <div v-if="run.employerContributionsCents" class="text-xs text-muted">
              Contributions {{ formatCents(run.employerContributionsCents) }}
            </div>
          </div>
        </div>

        <section class="space-y-2">
          <h3 class="font-semibold">
            Withdrawals from {{ run.bank }}
          </h3>
          <ul class="rounded-lg border border-default divide-y divide-default">
            <li v-for="(w, i) in run.withdrawals" :key="i" class="flex items-center gap-3 px-3 py-2">
              <UIcon :name="w.bank ? 'i-lucide-circle-check' : 'i-lucide-circle-dashed'" :class="w.bank ? 'text-success' : 'text-muted'" class="size-4 shrink-0" />
              <span class="font-medium">{{ w.label }}</span>
              <span class="flex-1 text-muted truncate">{{ w.bank ? `${date(w.bank.postedOn)} · ${w.bank.description}` : run.status === 'void' ? '' : 'Not matched to a bank line yet' }}</span>
              <span class="tabular-nums">{{ formatCents(w.amountCents) }}</span>
            </li>
          </ul>
          <p v-if="run.liabilityCents" class="text-xs text-muted">
            {{ formatCents(run.liabilityCents) }} went to Payroll liabilities: deductions or contributions owed to someone other than Gusto. When you pay it, enter that bank line to 2200 Payroll liabilities.
          </p>
        </section>

        <section class="space-y-2">
          <h3 class="font-semibold">
            People paid
          </h3>
          <div class="overflow-x-auto rounded-lg border border-default">
            <table class="w-full">
              <thead>
                <tr class="text-left text-xs text-muted border-b border-default">
                  <th class="py-1.5 px-3 font-medium">
                    Name
                  </th>
                  <th class="py-1.5 pr-3 font-medium text-right">
                    Gross
                  </th>
                  <th class="py-1.5 pr-3 font-medium text-right">
                    Taxes
                  </th>
                  <th class="py-1.5 pr-3 font-medium text-right">
                    Deductions
                  </th>
                  <th class="py-1.5 pr-3 font-medium text-right">
                    Net
                  </th>
                  <th class="py-1.5 pr-3 font-medium text-right">
                    Employer taxes
                  </th>
                </tr>
              </thead>
              <tbody class="divide-y divide-default tabular-nums">
                <tr v-for="p in run.people" :key="p.name">
                  <td class="py-1.5 px-3">
                    {{ p.name }}<div class="text-xs text-muted">
                      {{ p.code }} {{ p.account }}
                    </div>
                  </td>
                  <td class="py-1.5 pr-3 text-right">
                    {{ formatCents(p.grossCents) }}
                  </td>
                  <td class="py-1.5 pr-3 text-right">
                    {{ formatCents(p.employeeTaxesCents) }}
                  </td>
                  <td class="py-1.5 pr-3 text-right">
                    {{ formatCents(p.deductionsCents) }}
                  </td>
                  <td class="py-1.5 pr-3 text-right">
                    {{ formatCents(p.netPayCents) }}
                  </td>
                  <td class="py-1.5 pr-3 text-right">
                    {{ formatCents(p.employerTaxesCents) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section class="space-y-2">
          <h3 class="font-semibold">
            Entry in the books on {{ date(run.debitDate) }}
          </h3>
          <div class="rounded-lg border border-default divide-y divide-default">
            <div v-for="(l, i) in run.entry" :key="i" class="flex gap-3 px-3 py-1.5" :class="l.creditCents ? 'text-muted' : ''">
              <span class="flex-1" :class="{ 'pl-5': l.creditCents }">{{ l.code }} {{ l.account }}</span>
              <span class="w-24 text-right tabular-nums">{{ l.debitCents ? formatCents(l.debitCents) : '' }}</span>
              <span class="w-24 text-right tabular-nums">{{ l.creditCents ? formatCents(l.creditCents) : '' }}</span>
            </div>
          </div>
          <p class="text-xs text-muted">
            {{ run.provider === 'gusto' ? `Brought in from Gusto${run.fileName ? ` (${run.fileName})` : ''}` : 'Typed in by hand' }}<template v-if="run.memo">
              · {{ run.memo }}
            </template>
          </p>
        </section>

        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <form v-if="voiding" class="flex items-end gap-2" @submit.prevent="act('void')">
          <UFormField label="Why is this run being voided?" class="flex-1">
            <UInput v-model="reason" class="w-full" autofocus />
          </UFormField>
          <UButton color="neutral" variant="ghost" label="Cancel" @click="voiding = false" />
          <UButton type="submit" color="error" label="Void run" :loading="busy" :disabled="!reason.trim()" />
        </form>
        <div v-else-if="run.status === 'posted'" class="flex items-center gap-2">
          <UButton color="error" variant="ghost" icon="i-lucide-ban" label="Void this run" @click="voiding = true" />
          <span class="flex-1" />
          <UButton v-if="unmatched" color="neutral" variant="subtle" icon="i-lucide-search" label="Look for it in the bank again" :loading="busy" @click="act('match')" />
          <UButton label="Done" @click="open = false" />
        </div>
      </div>
      <UAlert v-else-if="error" color="error" variant="subtle" :title="error" />
      <p v-else class="text-sm text-muted">
        Loading…
      </p>
    </template>
  </UModal>
</template>
