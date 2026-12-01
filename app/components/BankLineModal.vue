<script setup lang="ts">
import { formatCents, parseDollars } from '#shared/practice'
import { ruleTextFrom } from '#shared/bank'

/** Everything that can be done with one bank line: split it, match it to entries in the books, or set it aside. */
export interface BankLine {
  id: string, postedOn: string, description: string, amountCents: number, checkNumber: string | null
  status: string, suggestedAccountId: string | null, payeeId: string | null, expenseId: string | null, note: string | null, postedTo: string[]
  candidates: { lineId: string, entryId: string, date: string, memo: string, source: string, amountCents: number, exact: boolean }[]
}
const props = defineProps<{ line: BankLine | null, accounts: { id: string, label: string }[], payees: { id: string, label: string }[], matters: { id: string, label: string }[], start?: 'split' | 'match', trust?: boolean }>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ done: [message: string] }>()

interface Part { accountId: string | undefined, amount: string }
const mode = ref<'split' | 'match'>('split')
const parts = ref<Part[]>([])
const note = ref('')
const payeeId = ref<string | undefined>()
const onMatter = ref(false)
const matterId = ref<string | undefined>()
const remember = ref(false)
const rememberText = ref('')
const picked = ref<string[]>([])
const busy = ref(false)
const error = ref('')
const total = computed(() => Math.abs(props.line?.amountCents ?? 0))
watch(open, (on) => {
  if (!on || !props.line) return
  error.value = ''
  mode.value = props.trust ? 'match' : props.start ?? 'split'
  parts.value = [{ accountId: props.line.suggestedAccountId ?? undefined, amount: (total.value / 100).toFixed(2) }]
  note.value = ''
  payeeId.value = props.line.payeeId ?? undefined
  onMatter.value = false
  matterId.value = undefined
  remember.value = false
  rememberText.value = ruleTextFrom(props.line.description)
  picked.value = props.line.candidates.filter(c => c.exact).slice(0, 1).map(c => c.lineId)
})

const cents = (v: string) => parseDollars(v) ?? 0
const left = computed(() => total.value - parts.value.reduce((n, p) => n + cents(p.amount), 0))
function addPart() {
  parts.value.push({ accountId: undefined, amount: left.value > 0 ? (left.value / 100).toFixed(2) : '' })
}
const pickedTotal = computed(() => (props.line?.candidates ?? []).filter(c => picked.value.includes(c.lineId)).reduce((n, c) => n + c.amountCents, 0))
const toggle = (id: string) => picked.value = picked.value.includes(id) ? picked.value.filter(x => x !== id) : [...picked.value, id]

async function run(path: string, body: Record<string, unknown>, message: string) {
  if (!props.line) return
  busy.value = true
  error.value = ''
  try {
    await $fetch(`/api/bank/transactions/${props.line.id}/${path}`, { method: 'POST', body })
    open.value = false
    emit('done', message)
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save this'
  }
  finally {
    busy.value = false
  }
}
function post() {
  if (parts.value.some(p => !p.accountId)) return void (error.value = 'Choose an account for every part')
  if (left.value !== 0) return void (error.value = `The parts are off by ${formatCents(Math.abs(left.value))}`)
  if (onMatter.value && !matterId.value) return void (error.value = 'Choose the matter this cost belongs to')
  run('categorize', {
    payeeId: payeeId.value ?? null,
    matterExpense: onMatter.value && parts.value.length === 1 ? { matterId: matterId.value, description: note.value || null } : null,
    splits: parts.value.map(p => ({ accountId: p.accountId, amountCents: cents(p.amount) })),
    note: note.value || null,
    remember: remember.value && parts.value.length === 1 ? rememberText.value : null
  }, 'Entered in the books')
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string) => day.format(new Date(`${d}T00:00:00Z`))
const SOURCE: Record<string, string> = { trust: 'Trust', payment: 'Payment', manual: 'By hand', bank: 'Bank' }
</script>

<template>
  <UModal v-model:open="open" :title="line?.description ?? ''" :description="line ? `${date(line.postedOn)} · ${line.amountCents > 0 ? 'Money in' : 'Money out'} ${formatCents(total)}${line.checkNumber ? ` · Check ${line.checkNumber}` : ''}` : ''" :ui="{ content: 'sm:max-w-2xl' }">
    <template #body>
      <div v-if="line" class="space-y-4">
        <UTabs v-if="!trust" v-model="mode" :items="[{ label: 'Enter in the books', value: 'split' }, { label: `Already in the books (${line.candidates.length})`, value: 'match' }]" :content="false" size="xs" />

        <form v-if="mode === 'split'" class="space-y-3" @submit.prevent="post">
          <div v-for="(p, i) in parts" :key="i" class="grid grid-cols-[1fr_8rem_2rem] gap-2 items-center">
            <USelectMenu v-model="p.accountId" :items="accounts" value-key="id" placeholder="Choose an account" class="w-full" />
            <UInput v-model="p.amount" inputmode="decimal" :ui="{ base: 'text-right' }" :aria-label="`Amount, part ${i + 1}`" />
            <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="xs" :disabled="parts.length === 1" aria-label="Remove part" @click="parts.splice(i, 1)" />
          </div>
          <div class="flex items-center gap-3 text-sm">
            <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-split" label="Split across another account" @click="addPart" />
            <span class="flex-1" />
            <span :class="left === 0 ? 'text-success' : 'text-error'">{{ left === 0 ? 'Adds up' : `${formatCents(Math.abs(left))} ${left > 0 ? 'left to assign' : 'too much'}` }}</span>
          </div>
          <div class="grid sm:grid-cols-2 gap-3">
            <UFormField :label="line.amountCents < 0 ? 'Paid to' : 'Received from'" hint="Optional">
              <USelectMenu v-model="payeeId" :items="payees" value-key="id" placeholder="Search your contacts" clear virtualize class="w-full" />
            </UFormField>
            <UFormField label="Note" hint="Optional">
              <UInput v-model="note" class="w-full" />
            </UFormField>
          </div>
          <div v-if="line.amountCents < 0 && parts.length === 1" class="space-y-2">
            <UCheckbox v-model="onMatter" label="This is a cost for a client's matter" description="It is added to the matter as a billable cost, so it goes on the next invoice. The note becomes its description." />
            <USelectMenu v-if="onMatter" v-model="matterId" :items="matters" value-key="id" placeholder="Choose a matter" icon="i-lucide-briefcase" virtualize class="w-full" />
          </div>
          <div v-if="parts.length === 1" class="flex items-center gap-3">
            <UCheckbox v-model="remember" label="Suggest this account whenever the description contains" />
            <UInput v-model="rememberText" size="sm" class="flex-1" :disabled="!remember" aria-label="Text to remember" />
          </div>
          <UAlert v-if="error" color="error" variant="subtle" :title="error" />
          <div class="flex items-center gap-2">
            <UButton color="neutral" variant="ghost" icon="i-lucide-eye-off" label="Leave out of the books" :disabled="busy" @click="run('ignore', { note: note || null }, 'Set aside')" />
            <span class="flex-1" />
            <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
            <UButton type="submit" label="Enter in the books" :loading="busy" :disabled="left !== 0" />
          </div>
        </form>

        <div v-else class="space-y-3">
          <p v-if="trust" class="text-sm text-muted">
            Tick the trust entry this bank line is. If it is not listed, record it on the matter in <NuxtLink to="/trust" class="text-primary underline">Trust</NuxtLink> first, then come back and match it.
          </p>
          <p v-else class="text-sm text-muted">
            Tick what this bank line is. Use this for a deposit of invoice payments, a transfer from trust, or a card payment, so the money is not counted twice.
          </p>
          <ul v-if="line.candidates.length" class="divide-y divide-default rounded-md border border-default text-sm">
            <li v-for="c in line.candidates" :key="c.lineId" class="flex items-center gap-3 px-3 py-2">
              <UCheckbox :model-value="picked.includes(c.lineId)" :aria-label="`Match ${c.memo}`" @update:model-value="toggle(c.lineId)" />
              <span class="text-muted whitespace-nowrap">{{ date(c.date) }}</span>
              <span class="flex-1 truncate">{{ c.memo }}</span>
              <UBadge color="neutral" variant="outline" size="sm" :label="SOURCE[c.source] ?? c.source" />
              <span class="tabular-nums">{{ formatCents(c.amountCents) }}</span>
            </li>
          </ul>
          <p v-else class="text-sm">
            Nothing in the books near this date moves money the same way for this amount or less.
          </p>
          <UAlert v-if="error" color="error" variant="subtle" :title="error" />
          <div class="flex items-center gap-2 text-sm">
            <span :class="pickedTotal === total ? 'text-success' : 'text-muted'">{{ formatCents(pickedTotal) }} of {{ formatCents(total) }} chosen</span>
            <span class="flex-1" />
            <UButton v-if="trust" color="neutral" variant="ghost" icon="i-lucide-eye-off" label="Leave out" :disabled="busy" @click="run('ignore', { note: null }, 'Set aside')" />
            <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
            <UButton label="Match" :loading="busy" :disabled="pickedTotal !== total || !picked.length" @click="run('match', { lineIds: picked }, 'Matched')" />
          </div>
        </div>
      </div>
    </template>
  </UModal>
</template>
