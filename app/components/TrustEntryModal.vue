<script setup lang="ts">
import { parseDollars, formatCents } from '#shared/practice'
import { TRUST_METHODS } from '#shared/trust'

/** Record a deposit into trust or a payment out of it. */
const props = defineProps<{
  kind: 'deposit' | 'disbursement'
  /** Fixes the matter, e.g. on the matter's own page. */
  matterId?: string
}>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ saved: [] }>()

const { options: matterOptions, load: loadMatters } = useMatterOptions()
const form = reactive({ matterId: undefined as string | undefined, date: today(), amount: '', party: '', method: 'check' as typeof TRUST_METHODS[number]['value'], reference: '', memo: '' })
const balance = ref<number | null>(null)
const busy = ref(false)
const error = ref('')
const isDeposit = computed(() => props.kind === 'deposit')

// Immediate, because the New button mounts this already open.
watch(open, async (on) => {
  if (!on) return
  Object.assign(form, { matterId: props.matterId, date: today(), amount: '', party: '', method: isDeposit.value ? 'check' : 'check', reference: '', memo: '' })
  error.value = ''
  if (!props.matterId && !matterOptions.value.length) await loadMatters()
}, { immediate: true })
watch(() => [open.value, form.matterId] as const, async ([on, id]) => {
  balance.value = null
  if (!on || !id) return
  const res = await $fetch('/api/trust/transactions', { query: { matterId: id, limit: 1 } })
  if (form.matterId === id) balance.value = res.balanceCents
}, { immediate: true })

async function save() {
  error.value = ''
  const amountCents = parseDollars(form.amount)
  if (!form.matterId) return void (error.value = 'Choose a matter')
  if (!amountCents || amountCents <= 0) return void (error.value = 'Enter an amount')
  busy.value = true
  try {
    await $fetch('/api/trust/transactions', { method: 'POST', body: {
      matterId: form.matterId, kind: props.kind, date: form.date, amountCents, party: form.party, method: form.method, reference: form.reference || null, memo: form.memo
    } })
    open.value = false
    emit('saved')
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save this'
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="isDeposit ? 'Record a trust deposit' : 'Pay out of trust'"
    :description="isDeposit ? 'Money received into the IOLTA account for a client matter.' : 'Money paid from the IOLTA account on a client matter\'s behalf.'"
  >
    <template #body>
      <form class="space-y-4" @submit.prevent="save">
        <UFormField v-if="!matterId" label="Matter">
          <PickOrAdd v-model="form.matterId" kind="matter" :items="matterOptions" :filter-fields="MATTER_FILTER_FIELDS" placeholder="Choose a matter" icon="i-lucide-briefcase" class="w-full" />
        </UFormField>
        <p v-if="balance !== null" class="text-sm text-muted">
          This matter holds <span class="font-medium text-highlighted">{{ formatCents(balance) }}</span> in trust.
        </p>
        <div class="grid grid-cols-2 gap-3">
          <UFormField label="Date">
            <UInput v-model="form.date" type="date" :max="today()" class="w-full" />
          </UFormField>
          <UFormField label="Amount">
            <UInput v-model="form.amount" inputmode="decimal" placeholder="0.00" class="w-full">
              <template #leading>
                <span class="text-muted">$</span>
              </template>
            </UInput>
          </UFormField>
        </div>
        <UFormField :label="isDeposit ? 'Received from' : 'Paid to'">
          <UInput v-model="form.party" class="w-full" />
        </UFormField>
        <div class="grid grid-cols-2 gap-3">
          <UFormField label="How">
            <USelect v-model="form.method" :items="[...TRUST_METHODS]" class="w-full" />
          </UFormField>
          <UFormField label="Reference" hint="Check number, etc.">
            <UInput v-model="form.reference" class="w-full" />
          </UFormField>
        </div>
        <UFormField label="What it is for">
          <UTextarea v-model="form.memo" :rows="2" autoresize class="w-full" />
        </UFormField>

        <UAlert v-if="error" color="error" variant="subtle" :title="error" />

        <div class="flex justify-end gap-2">
          <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
          <UButton type="submit" :label="isDeposit ? 'Record deposit' : 'Record payment out'" :loading="busy" />
        </div>
      </form>
    </template>
  </UModal>
</template>
