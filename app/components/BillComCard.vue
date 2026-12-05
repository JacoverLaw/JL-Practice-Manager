<script setup lang="ts">
import { PAY_METHOD_LABELS, type PaymentFees, type PayMethod } from '#shared/vendorPayments'

/** Settings for paying vendor bills: the BILL connection and what each way of paying costs. */
const toast = useToast()
const { data, refresh } = await useFetch('/api/integrations/bill')
const { data: banks } = await useFetch<{ accounts: { id: string, name: string, kind: string }[] }>('/api/bank')

interface Funding { id: string, name: string, lastFour: string | null, status: string }

const form = reactive({
  environment: 'sandbox' as 'sandbox' | 'production',
  username: '',
  organizationId: '',
  fundingAccountId: null as string | null,
  bankAccountId: null as string | null,
  devKey: '',
  password: ''
})
watchEffect(() => {
  if (data.value) Object.assign(form, { ...data.value.settings, devKey: '', password: '' })
})
const operating = computed(() => (banks.value?.accounts ?? []).filter(b => b.kind === 'checking'))
watchEffect(() => {
  if (!form.bankAccountId && operating.value.length === 1) form.bankAccountId = operating.value[0]!.id
})

const editingLogin = ref(false)
const busy = ref(false)
const error = ref('')
const funding = ref<Funding[]>([])
async function loadFunding() {
  if (!data.value?.connected) return
  try {
    funding.value = (await $fetch<{ fundingAccounts: Funding[] }>('/api/integrations/bill/accounts')).fundingAccounts
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not read the bank accounts from BILL'
  }
}
onMounted(loadFunding)

async function save() {
  busy.value = true
  error.value = ''
  try {
    const res = await $fetch<{ fundingAccounts: Funding[], settings: typeof form }>('/api/integrations/bill', {
      method: 'PUT', body: { ...form, devKey: form.devKey || undefined, password: form.password || undefined }
    })
    funding.value = res.fundingAccounts
    editingLogin.value = false
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: 'Connected to BILL', color: 'success' })
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save'
  }
  finally {
    busy.value = false
  }
}

// Trusting this computer: BILL texts a code, which lets the app pay for 30 days.
const trust = reactive({ challengeId: '', token: '', busy: false, error: '' })
async function sendCode() {
  trust.busy = true
  trust.error = ''
  try {
    trust.challengeId = (await $fetch<{ challengeId: string }>('/api/integrations/bill/challenge', { method: 'POST' })).challengeId
  }
  catch (e: any) {
    trust.error = e?.data?.statusMessage || 'BILL did not send a code'
  }
  finally {
    trust.busy = false
  }
}
async function checkCode() {
  trust.busy = true
  trust.error = ''
  try {
    await $fetch('/api/integrations/bill/trust', { method: 'POST', body: { challengeId: trust.challengeId, token: trust.token } })
    Object.assign(trust, { challengeId: '', token: '' })
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: 'BILL trusts this computer for 30 days', color: 'success' })
  }
  catch (e: any) {
    trust.error = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'BILL did not accept the code'
  }
  finally {
    trust.busy = false
  }
}

const confirmRemove = ref(false)
async function disconnect() {
  busy.value = true
  try {
    await $fetch('/api/integrations/bill', { method: 'DELETE' })
    confirmRemove.value = false
    funding.value = []
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: 'Disconnected from BILL', color: 'success' })
  }
  finally {
    busy.value = false
  }
}

// ── Fees ────────────────────────────────────────────────────────────────
const { data: feeData } = await useFetch<PaymentFees>('/api/settings/payment-fees')
const fees = ref<PaymentFees | null>(null)
watchEffect(() => {
  if (feeData.value) fees.value = JSON.parse(JSON.stringify(feeData.value))
})
const feeRows: { key: 'bank' | 'bill', method: PayMethod }[] = [
  ...(['ach', 'same_day_ach', 'wire', 'intl_wire'] as PayMethod[]).map(method => ({ key: 'bank' as const, method })),
  ...(['ach', 'check', 'intl_wire'] as PayMethod[]).map(method => ({ key: 'bill' as const, method }))
]
const money = (c: number) => (c / 100).toFixed(2)
const setFixed = (key: 'bank' | 'bill', m: PayMethod, v: string) => {
  const n = Math.round(Number(v.replace(/[$,]/g, '')) * 100)
  if (fees.value && Number.isFinite(n) && n >= 0) fees.value[key][m].fixedCents = n
}
const feesBusy = ref(false)
async function saveFees() {
  feesBusy.value = true
  try {
    feeData.value = await $fetch<PaymentFees>('/api/settings/payment-fees', { method: 'PUT', body: fees.value })
    toast.add({ title: 'Payment fees saved', color: 'success' })
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not save the fees', color: 'error' })
  }
  finally {
    feesBusy.value = false
  }
}
const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
</script>

<template>
  <UCard class="max-w-2xl">
    <template #header>
      <div class="flex items-center justify-between gap-3">
        <div>
          <h2 class="font-semibold">
            BILL vendor payments
          </h2>
          <p class="text-sm text-muted">
            Pay vendor bills by ACH, check or international wire from the operating account. Payments are recorded on the bill when BILL takes the money.
          </p>
        </div>
        <UBadge v-if="data!.ready && data!.settings.environment === 'sandbox'" color="warning" variant="subtle" label="Sandbox" />
        <UBadge v-else-if="data!.ready" color="success" variant="subtle" label="Ready to pay" />
        <UBadge v-else-if="data!.connected" color="warning" variant="subtle" label="Choose accounts" />
        <UBadge v-else color="neutral" variant="subtle" label="Not set up" />
      </div>
    </template>

    <form class="space-y-5" @submit.prevent="save">
      <UFormField label="Mode">
        <URadioGroup
          v-model="form.environment"
          orientation="horizontal"
          :items="[{ label: 'Sandbox (no real money)', value: 'sandbox' }, { label: 'Real payments', value: 'production' }]"
        />
      </UFormField>

      <div v-if="data!.connected && !editingLogin" class="flex items-center gap-3 text-sm">
        <span class="flex-1 text-muted">
          Signed in as {{ data!.settings.username }}, {{ data!.accountLabel }}. Developer key ends {{ data!.keyHint }}. Saved encrypted.
        </span>
        <UButton color="neutral" variant="outline" size="xs" label="Change sign-in" @click="editingLogin = true" />
      </div>
      <div v-else class="grid sm:grid-cols-2 gap-3">
        <UFormField label="Developer key" help="BILL, Settings, Sync & Integrations, Manage Developer Keys. Not the client ID or secret." class="sm:col-span-2">
          <UInput v-model="form.devKey" type="password" autocomplete="off" spellcheck="false" class="w-full font-mono" :placeholder="data!.connected ? 'Leave blank to keep the saved key' : ''" />
        </UFormField>
        <UFormField label="BILL email">
          <UInput v-model="form.username" autocomplete="off" class="w-full" />
        </UFormField>
        <UFormField label="BILL password">
          <UInput v-model="form.password" type="password" autocomplete="new-password" class="w-full" :placeholder="data!.connected ? 'Leave blank to keep it' : ''" />
        </UFormField>
        <UFormField label="Organization ID" help="At the bottom of BILL's Manage Developer Keys page; it starts with 008" class="sm:col-span-2">
          <UInput v-model="form.organizationId" autocomplete="off" class="w-full font-mono" />
        </UFormField>
      </div>

      <div v-if="data!.connected" class="grid sm:grid-cols-2 gap-3">
        <UFormField label="BILL pays from" help="The operating account as it is set up at BILL.">
          <USelect
            :model-value="form.fundingAccountId ?? undefined"
            :items="funding.map(f => ({ label: `${f.name}${f.lastFour ? ` ··${f.lastFour}` : ''}${f.status !== 'VERIFIED' ? ` (${f.status.toLowerCase()})` : ''}`, value: f.id }))"
            placeholder="Choose BILL's bank account" class="w-full"
            @update:model-value="v => form.fundingAccountId = (v as string) ?? null"
          />
        </UFormField>
        <UFormField label="Which is, in this app" help="Where BILL's withdrawals arrive on the Bank tab.">
          <USelect
            :model-value="form.bankAccountId ?? undefined"
            :items="operating.map(b => ({ label: b.name, value: b.id }))"
            placeholder="Choose the operating account" class="w-full"
            @update:model-value="v => form.bankAccountId = (v as string) ?? null"
          />
        </UFormField>
      </div>

      <UAlert v-if="error" color="error" variant="subtle" :title="error" />
      <div class="flex flex-wrap gap-2">
        <UButton type="submit" :label="data!.connected ? 'Save' : 'Connect'" :loading="busy" />
        <UButton v-if="editingLogin" color="neutral" variant="ghost" label="Cancel" @click="editingLogin = false" />
        <template v-if="data!.connected">
          <UButton v-if="!confirmRemove" color="error" variant="ghost" label="Disconnect" @click="confirmRemove = true" />
          <UButton v-else color="error" variant="soft" label="Yes, disconnect and forget the sign-in" :loading="busy" @click="disconnect" />
        </template>
      </div>
    </form>

    <div v-if="data!.connected" class="mt-6 pt-5 border-t border-default space-y-3">
      <div class="flex items-center gap-3">
        <div class="flex-1">
          <div class="font-medium text-sm">
            Trust this computer
          </div>
          <p class="text-sm text-muted">
            <template v-if="data!.trustedUntil">
              BILL lets this computer pay until {{ when.format(new Date(data!.trustedUntil)) }}. Renew it before then with a new code.
            </template>
            <template v-else>
              BILL pays only after a code from your phone. One code lets the app pay for 30 days.
            </template>
          </p>
        </div>
        <UButton v-if="!trust.challengeId" color="neutral" variant="outline" icon="i-lucide-smartphone" :label="data!.trustedUntil ? 'Renew' : 'Text me a code'" :loading="trust.busy" @click="sendCode" />
      </div>
      <form v-if="trust.challengeId" class="flex items-end gap-2" @submit.prevent="checkCode">
        <UFormField label="Code from BILL">
          <UInput v-model="trust.token" inputmode="numeric" autocomplete="one-time-code" maxlength="6" class="w-32 font-mono" />
        </UFormField>
        <UButton type="submit" label="Confirm" :loading="trust.busy" />
        <UButton color="neutral" variant="ghost" label="Cancel" @click="trust.challengeId = ''" />
      </form>
      <UAlert v-if="trust.error" color="error" variant="subtle" :title="trust.error" />
    </div>

    <div v-if="fees" class="mt-6 pt-5 border-t border-default space-y-3">
      <div>
        <div class="font-medium text-sm">
          What each payment costs
        </div>
        <p class="text-sm text-muted">
          Filled in when you pay a bill, and changeable there. The fee is booked as a bank fee on its own bank line.
        </p>
      </div>
      <UCheckbox v-model="fees.passThrough" label="Pass the fee on to the client when the expense is a cost for their matter, as its own line" />
      <table class="w-full text-sm">
        <thead>
          <tr class="text-xs text-muted text-left">
            <th class="font-medium py-1">
              Paid through
            </th>
            <th class="font-medium py-1">
              Method
            </th>
            <th class="font-medium py-1 text-right">
              Fee
            </th>
          </tr>
        </thead>
        <tbody class="divide-y divide-default">
          <tr v-for="r in feeRows" :key="`${r.key}-${r.method}`">
            <td class="py-1.5">
              {{ r.key === 'bank' ? 'Chase website' : 'BILL' }}
            </td>
            <td class="py-1.5">
              {{ PAY_METHOD_LABELS[r.method] }}
            </td>
            <td class="py-1.5 text-right">
              <span v-if="fees[r.key][r.method].percent" class="text-muted text-xs mr-2">{{ fees[r.key][r.method].percent }}%<template v-if="fees[r.key][r.method].maxCents != null">, at most ${{ money(fees[r.key][r.method].maxCents!) }}</template> +</span>
              <UInput :model-value="money(fees[r.key][r.method].fixedCents)" size="xs" class="w-24" :ui="{ base: 'text-right' }" :aria-label="`Fee, ${r.method}`" @change="(e: Event) => setFixed(r.key, r.method, (e.target as HTMLInputElement).value)" />
            </td>
          </tr>
        </tbody>
      </table>
      <div class="flex justify-end">
        <UButton color="neutral" variant="outline" label="Save fees" :loading="feesBusy" @click="saveFees" />
      </div>
    </div>
  </UCard>
</template>
