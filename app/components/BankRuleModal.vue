<script setup lang="ts">
import { watchDebounced } from '@vueuse/core'
import { formatCents, parseDollars } from '#shared/practice'
import { RULE_DIRECTIONS, RULE_TEXT_MATCHES, bankDisplayName } from '#shared/bank'

/**
 * Add or change a bank rule: the conditions a bank line must meet, and the
 * account (and payee) to suggest for it. While the conditions are typed, the
 * lines waiting for review that they fit are shown, so a rule can be checked
 * before it is saved.
 */
export interface BankRuleDraft {
  id?: string
  contains: string
  textMatch: 'contains' | 'starts' | 'exact'
  direction: 'any' | 'in' | 'out'
  minCents: number | null
  maxCents: number | null
  bankAccountId: string | null
  accountId: string | null
  payeeId: string | null
  active: boolean
}
const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{
  rule: Partial<BankRuleDraft> | null
  accounts: { id: string, label: string }[]
  payees: { id: string, label: string }[]
  bankAccounts: { id: string, name: string, kind: string }[]
}>()
const emit = defineEmits<{ saved: [], removed: [], added: [] }>()
const toast = useToast()

const form = reactive({ contains: '', textMatch: 'contains' as BankRuleDraft['textMatch'], direction: 'any' as BankRuleDraft['direction'], min: '', max: '', bankAccountId: 'all', accountId: undefined as string | undefined, payeeId: undefined as string | undefined, active: true })
const editing = computed(() => !!props.rule?.id)
watch(open, (on) => {
  if (!on) return
  const r = props.rule ?? {}
  Object.assign(form, {
    contains: r.contains ?? '',
    textMatch: r.textMatch ?? 'contains',
    direction: r.direction ?? 'any',
    min: r.minCents != null ? (r.minCents / 100).toFixed(2) : '',
    max: r.maxCents != null ? (r.maxCents / 100).toFixed(2) : '',
    bankAccountId: r.bankAccountId ?? 'all',
    accountId: r.accountId ?? undefined,
    payeeId: r.payeeId ?? undefined,
    active: r.active ?? true
  })
  error.value = ''
  fits.value = null
  void test()
}, { immediate: true })

const banks = computed(() => [{ label: 'Any bank account', value: 'all' }, ...props.bankAccounts.filter(b => b.kind !== 'trust').map(b => ({ label: b.name, value: b.id }))])
const amount = (v: string) => v.trim() === '' ? null : parseDollars(v)
const badAmount = computed(() => (form.min.trim() !== '' && amount(form.min) == null) || (form.max.trim() !== '' && amount(form.max) == null))
const conditions = computed(() => ({
  contains: form.contains.trim(),
  textMatch: form.textMatch,
  direction: form.direction,
  minCents: amount(form.min),
  maxCents: amount(form.max),
  bankAccountId: form.bankAccountId === 'all' ? null : form.bankAccountId
}))
const hasCondition = computed(() => conditions.value.contains !== '' || conditions.value.minCents != null || conditions.value.maxCents != null)

// The lines waiting for review that these conditions fit.
const fits = ref<{ count: number, sample: { id: string, postedOn: string, description: string, amountCents: number, bank: string }[] } | null>(null)
const testing = ref(false)
async function test() {
  if (!open.value || !hasCondition.value || badAmount.value) return void (fits.value = null)
  testing.value = true
  try {
    fits.value = await $fetch('/api/bank/rules/test', { method: 'POST', body: conditions.value })
  }
  catch {
    fits.value = null
  }
  finally {
    testing.value = false
  }
}
watchDebounced(conditions, test, { debounce: 300, deep: true })

const busy = ref(false)
const error = ref('')
async function save() {
  error.value = ''
  if (!hasCondition.value) return void (error.value = 'Give some text to look for, or an amount range')
  if (badAmount.value) return void (error.value = 'Enter the amounts as dollars, such as 25 or 25.00')
  if (!form.accountId) return void (error.value = 'Choose the account to suggest')
  busy.value = true
  try {
    const body = { ...conditions.value, accountId: form.accountId, payeeId: form.payeeId ?? null, active: form.active }
    if (editing.value) await $fetch(`/api/bank/rules/${props.rule!.id}`, { method: 'PUT', body })
    else await $fetch('/api/bank/rules', { method: 'POST', body })
    toast.add({ title: editing.value ? 'Rule saved' : 'Rule added', description: fits.value?.count ? `Suggestions updated on lines waiting for review.` : undefined, color: 'success' })
    open.value = false
    emit('saved')
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save the rule'
  }
  finally {
    busy.value = false
  }
}
async function remove() {
  if (!props.rule?.id) return
  busy.value = true
  try {
    await $fetch(`/api/bank/rules/${props.rule.id}`, { method: 'DELETE' })
    toast.add({ title: 'Rule deleted', color: 'success' })
    open.value = false
    emit('removed')
  }
  finally {
    busy.value = false
  }
}

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
const date = (d: string) => day.format(new Date(`${d}T00:00:00Z`))
</script>

<template>
  <UModal v-model:open="open" :title="editing ? 'Edit rule' : 'New rule'" description="When a bank line meets every condition you set, the app suggests the account and payee. Nothing is entered until you accept it." :ui="{ content: 'sm:max-w-2xl' }">
    <template #body>
      <form class="space-y-5" @submit.prevent="save">
        <section class="space-y-3">
          <h3 class="text-xs font-semibold uppercase tracking-wide text-muted">
            When a bank line
          </h3>
          <UFormField label="Description">
            <div class="flex gap-2">
              <USelect v-model="form.textMatch" :items="[...RULE_TEXT_MATCHES]" class="w-36 shrink-0" aria-label="How to compare the text" />
              <UInput v-model="form.contains" placeholder="Text from the bank's description, such as ADOBE" class="flex-1" autofocus />
            </div>
          </UFormField>
          <div class="grid gap-3 sm:grid-cols-2">
            <UFormField label="Money">
              <USelect v-model="form.direction" :items="[...RULE_DIRECTIONS]" class="w-full" />
            </UFormField>
            <UFormField label="Bank account">
              <USelect v-model="form.bankAccountId" :items="banks" class="w-full" />
            </UFormField>
          </div>
          <UFormField label="Amount" hint="Optional. Leave either end open.">
            <div class="flex items-center gap-2">
              <UInput v-model="form.min" inputmode="decimal" placeholder="From" class="w-36" :ui="{ base: 'text-right' }" aria-label="Lowest amount">
                <template #leading>
                  <span class="text-muted">$</span>
                </template>
              </UInput>
              <span class="text-muted text-sm">to</span>
              <UInput v-model="form.max" inputmode="decimal" placeholder="To" class="w-36" :ui="{ base: 'text-right' }" aria-label="Highest amount">
                <template #leading>
                  <span class="text-muted">$</span>
                </template>
              </UInput>
            </div>
          </UFormField>
        </section>

        <section class="space-y-3">
          <h3 class="text-xs font-semibold uppercase tracking-wide text-muted">
            Then suggest
          </h3>
          <div class="grid gap-3 sm:grid-cols-2">
            <UFormField label="Account" required>
              <PickOrAdd v-model="form.accountId" kind="account" :account-type="form.direction === 'in' ? 'income' : 'expense'" :items="accounts" placeholder="Choose an account" class="w-full" @created="emit('added')" />
            </UFormField>
            <UFormField label="Payee" hint="Optional">
              <PickOrAdd v-model="form.payeeId" :kind="form.direction === 'in' ? 'contact' : 'vendor'" :items="payees" placeholder="Search your contacts" clear virtualize class="w-full" @created="emit('added')" />
            </UFormField>
          </div>
          <USwitch v-if="editing" v-model="form.active" label="Rule is on" description="Switch it off to stop its suggestions without deleting it." />
        </section>

        <div class="rounded-md border border-default bg-elevated/40 px-3 py-2.5 text-sm space-y-1.5" aria-live="polite">
          <div class="flex items-center gap-2">
            <UIcon :name="testing ? 'i-lucide-loader-circle' : 'i-lucide-list-checks'" class="text-muted" :class="testing ? 'animate-spin' : ''" />
            <span v-if="!hasCondition" class="text-muted">Add a condition to see which lines it fits.</span>
            <span v-else-if="fits" class="font-medium">{{ fits.count === 0 ? 'Fits no lines waiting for review' : fits.count === 1 ? 'Fits 1 line waiting for review' : `Fits ${fits.count} lines waiting for review` }}</span>
          </div>
          <ul v-if="fits?.sample.length" class="text-xs text-muted space-y-0.5">
            <li v-for="s in fits.sample" :key="s.id" class="flex gap-3">
              <span class="w-14 shrink-0">{{ date(s.postedOn) }}</span>
              <span class="flex-1 truncate" :title="s.description">{{ bankDisplayName(s.description) }} <span class="opacity-70">· {{ s.bank }}</span></span>
              <span class="tabular-nums">{{ s.amountCents > 0 ? '+' : '−' }}{{ formatCents(Math.abs(s.amountCents)) }}</span>
            </li>
            <li v-if="fits.count > fits.sample.length">
              and {{ fits.count - fits.sample.length }} more
            </li>
          </ul>
        </div>

        <UAlert v-if="error" color="error" variant="subtle" :title="error" />

        <div class="flex items-center gap-2">
          <UButton v-if="editing" color="error" variant="ghost" icon="i-lucide-trash-2" label="Delete rule" :disabled="busy" @click="remove" />
          <span class="flex-1" />
          <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
          <UButton type="submit" :label="editing ? 'Save rule' : 'Add rule'" :loading="busy" />
        </div>
      </form>
    </template>
  </UModal>
</template>
