<script setup lang="ts">
import { formatCents, parseDollars } from '#shared/practice'

/** Type in a journal entry: as many lines as needed, saved only when debits equal credits. */
const props = defineProps<{ accounts: { id: string, code: string, name: string, archived: boolean, systemKey: string | null }[] }>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ saved: [] }>()

interface Line { accountId: string | undefined, debit: string, credit: string }
const blank = (): Line => ({ accountId: undefined, debit: '', credit: '' })
const form = reactive({ date: today(), memo: '', lines: [blank(), blank()] as Line[] })
const busy = ref(false)
const error = ref('')
watch(open, (on) => {
  if (!on) return
  error.value = ''
  Object.assign(form, { date: today(), memo: '', lines: [blank(), blank()] })
})

// Trust accounts change only through Trust, so they are not offered here.
const items = computed(() => props.accounts
  .filter(a => !a.archived && a.systemKey !== 'trust_bank' && a.systemKey !== 'client_trust_funds')
  .map(a => ({ id: a.id, label: `${a.code} ${a.name}` })))
const cents = (v: string) => parseDollars(v) ?? 0
const debit = computed(() => form.lines.reduce((n, l) => n + cents(l.debit), 0))
const credit = computed(() => form.lines.reduce((n, l) => n + cents(l.credit), 0))
const off = computed(() => debit.value - credit.value)

/** Typing on one side clears the other: a line is a debit or a credit. */
function typed(line: Line, side: 'debit' | 'credit') {
  if (line[side]) line[side === 'debit' ? 'credit' : 'debit'] = ''
}

async function save() {
  error.value = ''
  const lines = form.lines.filter(l => l.accountId || l.debit || l.credit)
  if (lines.some(l => !l.accountId)) return void (error.value = 'Choose an account on every line')
  if (lines.length < 2) return void (error.value = 'An entry needs at least two lines')
  if (off.value !== 0) return void (error.value = `Debits and credits differ by ${formatCents(Math.abs(off.value))}`)
  busy.value = true
  try {
    await $fetch('/api/accounting/entries', { method: 'POST', body: {
      date: form.date, memo: form.memo, lines: lines.map(l => ({ accountId: l.accountId, debitCents: cents(l.debit), creditCents: cents(l.credit) }))
    } })
    open.value = false
    emit('saved')
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save the entry'
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <UModal v-model:open="open" title="New journal entry" description="For adjustments the app does not make by itself. Entries are never edited; a mistake is reversed." :ui="{ content: 'sm:max-w-3xl' }">
    <template #body>
      <form class="space-y-4" @submit.prevent="save">
        <div class="grid grid-cols-4 gap-3">
          <UFormField label="Date">
            <UInput v-model="form.date" type="date" :max="today()" class="w-full" />
          </UFormField>
          <UFormField label="What it is for" class="col-span-3">
            <UInput v-model="form.memo" class="w-full" />
          </UFormField>
        </div>

        <div class="space-y-2">
          <div class="grid grid-cols-[1fr_7rem_7rem_2rem] gap-2 text-xs text-muted">
            <span>Account</span><span class="text-right">Debit</span><span class="text-right">Credit</span><span />
          </div>
          <div v-for="(line, i) in form.lines" :key="i" class="grid grid-cols-[1fr_7rem_7rem_2rem] gap-2 items-center">
            <USelectMenu v-model="line.accountId" :items="items" value-key="id" placeholder="Choose an account" class="w-full" />
            <UInput v-model="line.debit" inputmode="decimal" placeholder="0.00" :ui="{ base: 'text-right' }" :aria-label="`Debit, line ${i + 1}`" @update:model-value="typed(line, 'debit')" />
            <UInput v-model="line.credit" inputmode="decimal" placeholder="0.00" :ui="{ base: 'text-right' }" :aria-label="`Credit, line ${i + 1}`" @update:model-value="typed(line, 'credit')" />
            <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="xs" :disabled="form.lines.length <= 2" aria-label="Remove line" @click="form.lines.splice(i, 1)" />
          </div>
          <div class="grid grid-cols-[1fr_7rem_7rem_2rem] gap-2 items-center border-t border-default pt-2 text-sm">
            <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-plus" label="Add a line" class="justify-self-start" @click="form.lines.push(blank())" />
            <span class="text-right tabular-nums font-medium">{{ formatCents(debit) }}</span>
            <span class="text-right tabular-nums font-medium">{{ formatCents(credit) }}</span>
            <span />
          </div>
          <p class="text-sm" :class="off === 0 && debit > 0 ? 'text-success' : 'text-muted'">
            {{ debit === 0 && credit === 0 ? 'Debits must equal credits.' : off === 0 ? 'In balance.' : `Off by ${formatCents(Math.abs(off))}.` }}
          </p>
        </div>

        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <div class="flex justify-end gap-2">
          <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
          <UButton type="submit" label="Record entry" :loading="busy" :disabled="off !== 0 || debit === 0 || !form.memo.trim()" />
        </div>
      </form>
    </template>
  </UModal>
</template>
