<script setup lang="ts">
import { formatCents, parseDollars } from '#shared/practice'
import { defaultWithdrawals, netPayGap, payrollPlan } from '#shared/payroll'

/**
 * Reviews a payroll run before it goes in the books: what each person was
 * paid, which wage account it goes to, and the withdrawals Gusto made. Starts
 * from a run read out of Gusto's report, or blank to type one in.
 */
export interface PayrollDraft {
  checkDate: string
  debitDate: string
  periodStart: string | null
  periodEnd: string | null
  bankAccountId: string | null
  employees: { name: string, wageAccountId: string | null, grossCents: number, employeeTaxesCents: number, deductionsCents: number, reimbursementsCents: number, netPayCents: number, employerTaxesCents: number, employerContributionsCents: number }[]
  withdrawals: { label: string, amountCents: number }[]
  provider: 'gusto' | 'manual'
  fileName?: string | null
  bankLinesFound?: number
}
const props = defineProps<{
  draft: PayrollDraft | null
  accounts: { id: string, code: string, name: string, systemKey: string | null }[]
  banks: { id: string, name: string }[]
  officerAccountId: string | null
  today: string
}>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ done: [message: string] }>()

const FIELDS = [
  { key: 'grossCents', label: 'Gross pay' },
  { key: 'employeeTaxesCents', label: 'Employee taxes' },
  { key: 'deductionsCents', label: 'Deductions' },
  { key: 'reimbursementsCents', label: 'Reimbursements' },
  { key: 'netPayCents', label: 'Net pay' },
  { key: 'employerTaxesCents', label: 'Employer taxes' },
  { key: 'employerContributionsCents', label: 'Employer contributions' }
] as const
type Key = typeof FIELDS[number]['key']
interface Person { name: string, wageAccountId: string | undefined, amounts: Record<Key, string> }

const form = reactive({
  checkDate: '', debitDate: '', periodStart: '', periodEnd: '', bankAccountId: undefined as string | undefined,
  people: [] as Person[], withdrawals: [] as { label: string, amount: string }[], reimbursementAccountId: undefined as string | undefined, memo: ''
})
const busy = ref(false)
const error = ref('')
const dollars = (c: number) => c ? (c / 100).toFixed(2) : ''
const cents = (v: string) => parseDollars(v) ?? 0
const longDay = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const longDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) ? longDay.format(new Date(`${d}T00:00:00Z`)) : '…'
const blankAmounts = () => Object.fromEntries(FIELDS.map(f => [f.key, ''])) as Record<Key, string>

watch(open, (on) => {
  if (!on) return
  error.value = ''
  const d = props.draft
  Object.assign(form, {
    checkDate: d?.checkDate ?? props.today,
    debitDate: d?.debitDate ?? props.today,
    periodStart: d?.periodStart ?? '',
    periodEnd: d?.periodEnd ?? '',
    bankAccountId: d?.bankAccountId ?? props.banks[0]?.id,
    people: d
      ? d.employees.map(e => ({ name: e.name, wageAccountId: e.wageAccountId ?? props.officerAccountId ?? undefined, amounts: Object.fromEntries(FIELDS.map(f => [f.key, dollars(e[f.key])])) as Record<Key, string> }))
      : [{ name: '', wageAccountId: props.officerAccountId ?? undefined, amounts: blankAmounts() }],
    withdrawals: (d?.withdrawals ?? []).map(w => ({ label: w.label, amount: dollars(w.amountCents) })),
    reimbursementAccountId: undefined,
    memo: ''
  })
}, { immediate: true })

const employees = computed(() => form.people.map(p => ({
  name: p.name.trim(), wageAccountId: p.wageAccountId ?? '',
  ...Object.fromEntries(FIELDS.map(f => [f.key, cents(p.amounts[f.key])])) as Record<Key, number>
})))
const withdrawals = computed(() => form.withdrawals.map(w => ({ label: w.label.trim() || 'Withdrawal', amountCents: cents(w.amount) })).filter(w => w.amountCents > 0))
const plan = computed(() => payrollPlan({ employees: employees.value, withdrawals: withdrawals.value, reimbursementAccountId: form.reimbursementAccountId ?? null }))
const t = computed(() => plan.value.totals)

/** Typed in by hand, the withdrawals follow the figures until changed. */
const touchedWithdrawals = ref(false)
// One getter each: a single getter returning a new array counts as a change every time, and setting the withdrawals would then run this forever.
watch([() => t.value.netPayCents, () => t.value.employeeTaxesCents, () => t.value.employerTaxesCents], () => {
  if (touchedWithdrawals.value || props.draft?.provider === 'gusto') return
  form.withdrawals = defaultWithdrawals(t.value).map(w => ({ label: w.label, amount: dollars(w.amountCents) }))
})
watch(open, () => touchedWithdrawals.value = false)
function resetWithdrawals() {
  form.withdrawals = defaultWithdrawals(t.value).map(w => ({ label: w.label, amount: dollars(w.amountCents) }))
  touchedWithdrawals.value = false
}
function oneWithdrawal() {
  form.withdrawals = [{ label: 'Payroll', amount: dollars(defaultWithdrawals(t.value).reduce((n, w) => n + w.amountCents, 0)) }]
  touchedWithdrawals.value = true
}

const accountItems = computed(() => props.accounts.map(a => ({ label: `${a.code} ${a.name}`, value: a.id })))
const wageItems = computed(() => {
  const first = ['officer_salary', 'staff_wages']
  return [...props.accounts].sort((a, b) => Number(first.includes(b.systemKey ?? '')) - Number(first.includes(a.systemKey ?? '')) || a.code.localeCompare(b.code))
    .map(a => ({ label: `${a.code} ${a.name}`, value: a.id }))
})
const accountName = (key: string) => {
  const a = props.accounts.find(x => x.systemKey === key)
  return a ? `${a.code} ${a.name}` : key
}
const bankName = computed(() => props.banks.find(b => b.id === form.bankAccountId)?.name ?? 'Bank')

/** The entry as it will be posted, for the person to see before saving. */
const entry = computed(() => {
  const lines: { account: string, debit: number, credit: number }[] = []
  const wages = new Map<string, number>()
  for (const e of employees.value) if (e.grossCents) wages.set(e.wageAccountId, (wages.get(e.wageAccountId) ?? 0) + e.grossCents)
  for (const [id, c] of wages) {
    const a = props.accounts.find(x => x.id === id)
    lines.push({ account: a ? `${a.code} ${a.name}` : 'Wages (choose an account)', debit: c, credit: 0 })
  }
  if (t.value.employerTaxesCents) lines.push({ account: accountName('payroll_taxes'), debit: t.value.employerTaxesCents, credit: 0 })
  if (t.value.employerContributionsCents) lines.push({ account: accountName('employee_benefits'), debit: t.value.employerContributionsCents, credit: 0 })
  if (t.value.reimbursementsCents) {
    const a = props.accounts.find(x => x.id === form.reimbursementAccountId)
    lines.push({ account: a ? `${a.code} ${a.name}` : 'Reimbursements (choose an account)', debit: t.value.reimbursementsCents, credit: 0 })
  }
  for (const w of withdrawals.value) lines.push({ account: `${bankName.value}: ${w.label}`, debit: 0, credit: w.amountCents })
  if (plan.value.liabilityCents > 0) lines.push({ account: `2200 Payroll liabilities`, debit: 0, credit: plan.value.liabilityCents })
  return lines
})

function addPerson() {
  form.people.push({ name: '', wageAccountId: props.officerAccountId ?? undefined, amounts: blankAmounts() })
}

async function save() {
  error.value = ''
  if (form.people.some(p => !p.name.trim())) return void (error.value = 'Give every person a name')
  if (form.people.some(p => !p.wageAccountId)) return void (error.value = 'Choose a wage account for every person')
  if (!withdrawals.value.length) return void (error.value = 'Add the withdrawal Gusto made')
  if (plan.value.errors.length) return void (error.value = plan.value.errors[0]!)
  busy.value = true
  try {
    const result = await $fetch<{ id: string, matched: number }>('/api/payroll', {
      method: 'POST',
      body: {
        checkDate: form.checkDate, debitDate: form.debitDate, periodStart: form.periodStart || null, periodEnd: form.periodEnd || null,
        bankAccountId: form.bankAccountId, employees: employees.value, withdrawals: withdrawals.value,
        reimbursementAccountId: t.value.reimbursementsCents ? form.reimbursementAccountId : null,
        provider: props.draft?.provider ?? 'manual', fileName: props.draft?.fileName ?? null, memo: form.memo || null
      }
    })
    open.value = false
    emit('done', result.matched
      ? `Payroll entered, and ${result.matched === 1 ? 'its withdrawal was' : `${result.matched} withdrawals were`} matched on the Bank tab`
      : 'Payroll entered. Its withdrawals will be offered for matching when the bank file comes in.')
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not enter this payroll run'
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <UModal v-model:open="open" :title="draft?.provider === 'gusto' ? 'Review payroll from Gusto' : 'Enter a payroll run'" description="Check the figures, then enter the run in the books. Each withdrawal is matched to its own line on the Bank tab." :ui="{ content: 'sm:max-w-5xl' }">
    <template #body>
      <form class="space-y-5" @submit.prevent="save">
        <div class="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <UFormField label="Payday (check date)">
            <UInput v-model="form.checkDate" type="date" class="w-full" />
          </UFormField>
          <UFormField label="Money left the bank" :help="draft?.bankLinesFound ? 'Found in the bank feed' : 'Usually a few days before payday'">
            <UInput v-model="form.debitDate" type="date" :max="today" class="w-full" />
          </UFormField>
          <UFormField label="Period from">
            <UInput v-model="form.periodStart" type="date" class="w-full" />
          </UFormField>
          <UFormField label="Period to">
            <UInput v-model="form.periodEnd" type="date" class="w-full" />
          </UFormField>
          <UFormField label="Paid from">
            <USelect v-model="form.bankAccountId" :items="banks.map(b => ({ label: b.name, value: b.id }))" class="w-full" />
          </UFormField>
        </div>

        <section class="space-y-3">
          <h3 class="text-sm font-semibold">
            People paid
          </h3>
          <div v-for="(p, i) in form.people" :key="i" class="rounded-lg border border-default p-3 space-y-3">
            <div class="flex flex-wrap items-end gap-3">
              <UFormField label="Name" class="flex-1 min-w-48">
                <UInput v-model="p.name" class="w-full" />
              </UFormField>
              <UFormField label="Wages go to" class="w-72">
                <USelect v-model="p.wageAccountId" :items="wageItems" class="w-full" />
              </UFormField>
              <UButton v-if="form.people.length > 1" icon="i-lucide-x" color="neutral" variant="ghost" :aria-label="`Remove ${p.name || 'this person'}`" @click="form.people.splice(i, 1)" />
            </div>
            <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
              <UFormField v-for="f in FIELDS" :key="f.key" :label="f.label" :ui="{ label: 'text-xs' }">
                <UInput v-model="p.amounts[f.key]" inputmode="decimal" placeholder="0.00" class="w-full" :ui="{ base: 'text-right tabular-nums' }" />
              </UFormField>
            </div>
            <p v-if="employees[i] && netPayGap(employees[i]!) !== 0" class="text-xs text-error">
              Gross less taxes and deductions plus reimbursements is {{ formatCents(employees[i]!.netPayCents + netPayGap(employees[i]!)) }}, not {{ formatCents(employees[i]!.netPayCents) }}.
            </p>
          </div>
          <UButton icon="i-lucide-plus" color="neutral" variant="ghost" size="sm" label="Add a person" @click="addPerson" />
          <UFormField v-if="t.reimbursementsCents" label="Reimbursements are for" class="max-w-sm">
            <USelect v-model="form.reimbursementAccountId" :items="accountItems" placeholder="Choose an expense account" class="w-full" />
          </UFormField>
        </section>

        <div class="grid lg:grid-cols-2 gap-5">
          <section class="space-y-2">
            <h3 class="text-sm font-semibold">
              The run in four parts
            </h3>
            <dl class="rounded-lg border border-default divide-y divide-default text-sm">
              <div class="flex justify-between px-3 py-2">
                <dt>Gross wages</dt><dd class="tabular-nums font-medium">
                  {{ formatCents(t.grossCents) }}
                </dd>
              </div>
              <div class="flex justify-between px-3 py-2">
                <dt>Withheld from employees <span class="text-muted">(taxes {{ formatCents(t.employeeTaxesCents) }}, deductions {{ formatCents(t.deductionsCents) }})</span></dt><dd class="tabular-nums">
                  {{ formatCents(t.employeeTaxesCents + t.deductionsCents) }}
                </dd>
              </div>
              <div class="flex justify-between px-3 py-2">
                <dt>Net pay <span v-if="t.reimbursementsCents" class="text-muted">(with {{ formatCents(t.reimbursementsCents) }} reimbursed)</span></dt><dd class="tabular-nums">
                  {{ formatCents(t.netPayCents) }}
                </dd>
              </div>
              <div class="flex justify-between px-3 py-2">
                <dt>Employer taxes <span v-if="t.employerContributionsCents" class="text-muted">(and {{ formatCents(t.employerContributionsCents) }} contributions)</span></dt><dd class="tabular-nums">
                  {{ formatCents(t.employerTaxesCents + t.employerContributionsCents) }}
                </dd>
              </div>
              <div class="flex justify-between px-3 py-2 bg-elevated/50">
                <dt class="font-medium">
                  Cost to the firm
                </dt><dd class="tabular-nums font-semibold">
                  {{ formatCents(plan.costCents) }}
                </dd>
              </div>
            </dl>

            <div class="flex items-center gap-2 pt-2">
              <h3 class="text-sm font-semibold flex-1">
                Withdrawals by Gusto
              </h3>
              <UButton size="xs" color="neutral" variant="ghost" label="Net pay and taxes" @click="resetWithdrawals" />
              <UButton size="xs" color="neutral" variant="ghost" label="All in one" @click="oneWithdrawal" />
            </div>
            <div v-for="(w, i) in form.withdrawals" :key="i" class="flex items-center gap-2">
              <UInput v-model="w.label" size="sm" class="flex-1" aria-label="What the withdrawal was for" @update:model-value="touchedWithdrawals = true" />
              <UInput v-model="w.amount" size="sm" inputmode="decimal" class="w-32" :ui="{ base: 'text-right tabular-nums' }" aria-label="Amount" @update:model-value="touchedWithdrawals = true" />
              <UButton icon="i-lucide-x" size="xs" color="neutral" variant="ghost" aria-label="Remove withdrawal" @click="form.withdrawals.splice(i, 1); touchedWithdrawals = true" />
            </div>
            <UButton icon="i-lucide-plus" size="xs" color="neutral" variant="ghost" label="Add a withdrawal" @click="form.withdrawals.push({ label: '', amount: '' }); touchedWithdrawals = true" />
            <p v-if="plan.liabilityCents > 0" class="text-xs text-muted">
              {{ formatCents(plan.liabilityCents) }} did not leave through Gusto (deductions or contributions paid to someone else), so it stays owed in Payroll liabilities until it is paid.
            </p>
          </section>

          <section class="space-y-2">
            <h3 class="text-sm font-semibold">
              Entry in the books on {{ longDate(form.debitDate) }}
            </h3>
            <div class="rounded-lg border border-default text-sm divide-y divide-default">
              <div v-for="(l, i) in entry" :key="i" class="flex gap-3 px-3 py-1.5" :class="l.credit ? 'text-muted' : ''">
                <span class="flex-1" :class="{ 'pl-5': l.credit }">{{ l.account }}</span>
                <span class="w-24 text-right tabular-nums">{{ l.debit ? formatCents(l.debit) : '' }}</span>
                <span class="w-24 text-right tabular-nums">{{ l.credit ? formatCents(l.credit) : '' }}</span>
              </div>
            </div>
            <UFormField label="Note (optional)">
              <UInput v-model="form.memo" class="w-full" />
            </UFormField>
          </section>
        </div>

        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <UAlert v-else-if="plan.errors.length && employees.some(e => e.grossCents || e.netPayCents)" color="warning" variant="subtle" :title="plan.errors[0]" />
        <div class="flex justify-end gap-2">
          <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
          <UButton type="submit" label="Enter in the books" :loading="busy" />
        </div>
      </form>
    </template>
  </UModal>
</template>
