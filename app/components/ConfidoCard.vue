<script setup lang="ts">
const toast = useToast()
const { data, refresh } = await useFetch('/api/integrations/confido')

interface BankAccount { id: string, nickname: string, category: string, lastFour: string | null, isDefault: boolean }

const form = reactive({
  environment: 'sandbox' as 'sandbox' | 'production',
  operatingBankAccountId: null as string | null,
  trustBankAccountId: null as string | null,
  allowCard: true,
  allowAch: true,
  passCardFee: false,
  autoLink: true,
  apiKey: ''
})
watchEffect(() => {
  if (data.value) Object.assign(form, { ...data.value.settings, apiKey: '' })
})

const editingKey = ref(false)
const busy = ref(false)
const error = ref('')
const accounts = ref<BankAccount[]>([])
const accountsError = ref('')

async function loadAccounts() {
  if (!data.value?.connected) return
  accountsError.value = ''
  try {
    accounts.value = (await $fetch('/api/integrations/confido/accounts')).bankAccounts
  }
  catch (e: any) {
    accountsError.value = e?.data?.statusMessage || 'Could not read the bank accounts from Confido'
  }
}
onMounted(loadAccounts)

const accountItems = computed(() => accounts.value.map(a => ({
  label: `${a.nickname}${a.lastFour ? ` ··${a.lastFour}` : ''} (${a.category})`,
  value: a.id,
  disabled: a.category.toLowerCase().includes('trust')
})))

const trustItems = computed(() => accounts.value.filter(a => a.category.toLowerCase().includes('trust')).map(a => ({
  label: `${a.nickname}${a.lastFour ? ` ··${a.lastFour}` : ''} (${a.category})`,
  value: a.id
})))

async function save() {
  busy.value = true
  error.value = ''
  try {
    const res = await $fetch('/api/integrations/confido', { method: 'PUT', body: { ...form, apiKey: form.apiKey || undefined } })
    accounts.value = res.bankAccounts
    // The first time, pick the operating account when there is only one.
    if (!form.operatingBankAccountId) {
      const operating = res.bankAccounts.filter(a => !a.category.toLowerCase().includes('trust'))
      if (operating.length === 1) {
        form.operatingBankAccountId = operating[0]!.id
        await $fetch('/api/integrations/confido', { method: 'PUT', body: { ...form, apiKey: undefined } })
      }
    }
    form.apiKey = ''
    editingKey.value = false
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: res.firmName ? `Connected to Confido as ${res.firmName}` : 'Confido settings saved', color: 'success' })
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save'
  }
  finally {
    busy.value = false
  }
}

const checking = ref(false)
async function checkNow() {
  checking.value = true
  try {
    const r = await $fetch('/api/online-payments/sync', { method: 'POST' })
    const n = r.recorded.length
    toast.add({
      title: n ? `Recorded ${n} online payment${n === 1 ? '' : 's'}` : 'No new online payments',
      description: r.problems.length ? r.problems.join(' ') : undefined,
      color: r.problems.length ? 'warning' : 'success'
    })
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Confido did not answer', color: 'error' })
  }
  finally {
    checking.value = false
  }
}

const confirmRemove = ref(false)
async function disconnect() {
  busy.value = true
  try {
    await $fetch('/api/integrations/confido', { method: 'DELETE' })
    confirmRemove.value = false
    accounts.value = []
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: 'Disconnected from Confido', color: 'success' })
  }
  finally {
    busy.value = false
  }
}
const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
</script>

<template>
  <UCard class="max-w-2xl">
    <template #header>
      <div class="flex items-center justify-between gap-3">
        <div>
          <h2 class="font-semibold">
            Confido online payments
          </h2>
          <p class="text-sm text-muted">
            Clients pay invoices by card or bank transfer on Confido's page. Payments are recorded here by themselves.
          </p>
        </div>
        <UBadge v-if="data!.ready && data!.settings.environment === 'sandbox'" color="warning" variant="subtle" label="Sandbox" />
        <UBadge v-else-if="data!.ready" color="success" variant="subtle" label="Taking payments" />
        <UBadge v-else-if="data!.connected" color="warning" variant="subtle" label="Choose an account" />
        <UBadge v-else color="neutral" variant="subtle" label="Not set up" />
      </div>
    </template>

    <form class="space-y-5" @submit.prevent="save">
      <UFormField label="Mode">
        <URadioGroup
          v-model="form.environment"
          orientation="horizontal"
          :items="[{ label: 'Sandbox (test cards, no real money)', value: 'sandbox' }, { label: 'Real payments', value: 'production' }]"
        />
      </UFormField>

      <UFormField label="API key" :help="data!.connected && !editingKey ? undefined : 'A firm API key from Confido (Settings, API Tokens). Sandbox and live keys are different.'">
        <div v-if="data!.connected && !editingKey" class="flex items-center gap-3">
          <span class="text-sm text-muted flex-1">
            Saved and encrypted (ends {{ data!.keyHint }}){{ data!.firmName ? `, for ${data!.firmName}` : '' }}<span v-if="data!.connectedAt"> since {{ when.format(new Date(data!.connectedAt)) }}</span>.
          </span>
          <UButton color="neutral" variant="outline" size="xs" label="Replace" @click="editingKey = true" />
        </div>
        <UInput v-else v-model="form.apiKey" type="password" autocomplete="off" spellcheck="false" class="w-full font-mono" placeholder="f_secret_…" />
      </UFormField>

      <UFormField v-if="data!.connected" label="Invoice payments go into" help="Earned fees, so always the operating account. Trust accounts cannot be chosen.">
        <USelect :model-value="form.operatingBankAccountId ?? undefined" :items="accountItems" placeholder="Choose the operating account" class="w-full" @update:model-value="v => form.operatingBankAccountId = (v as string) ?? null" />
        <p v-if="accountsError" class="text-sm text-error mt-1">
          {{ accountsError }}
        </p>
      </UFormField>

      <UFormField v-if="data!.connected" label="Retainers from new clients go into" help="Client money, so only trust accounts can be chosen. Used for the retainer link on a prospect.">
        <USelect :model-value="form.trustBankAccountId ?? undefined" :items="trustItems" placeholder="Choose the trust account" class="w-full" @update:model-value="v => form.trustBankAccountId = (v as string) ?? null" />
      </UFormField>

      <div class="space-y-2">
        <UCheckbox v-model="form.allowAch" label="Accept bank transfer (ACH): 1%, at most $30" />
        <UCheckbox v-model="form.allowCard" label="Accept card: 2.95%" />
        <UCheckbox v-model="form.passCardFee" label="Add the card fee to what the client pays, where state rules allow" />
        <UCheckbox v-model="form.autoLink" label="Add a payment link to invoice and reminder emails by itself" />
      </div>

      <UAlert v-if="error" color="error" variant="subtle" :title="error" />

      <div class="flex flex-wrap gap-2">
        <UButton type="submit" :label="data!.connected ? 'Save' : 'Connect'" :loading="busy" :disabled="!data!.connected && !form.apiKey" />
        <UButton v-if="editingKey" color="neutral" variant="ghost" label="Cancel" @click="editingKey = false; form.apiKey = ''" />
        <UButton v-if="data!.ready" color="neutral" variant="outline" icon="i-lucide-refresh-cw" label="Check for payments now" :loading="checking" @click="checkNow" />
        <template v-if="data!.connected">
          <UButton v-if="!confirmRemove" color="error" variant="ghost" label="Disconnect" @click="confirmRemove = true" />
          <UButton v-else color="error" variant="soft" label="Yes, disconnect and forget the key" :loading="busy" @click="disconnect" />
        </template>
      </div>
      <p v-if="data!.ready" class="text-xs text-muted">
        The app asks Confido about new payments every 10 minutes. Nothing on this computer is opened to the internet.
      </p>
    </form>
  </UCard>
</template>
