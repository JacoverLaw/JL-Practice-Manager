<script setup lang="ts">
/**
 * Settings for paying foreign vendors through Wise: the API token, the
 * business profile, and the Wise USD balance, which has its own account in
 * the books. Top-ups from Chase are filed there by a bank rule.
 */
const toast = useToast()
const { data, refresh } = await useFetch('/api/integrations/wise')

interface Profile { id: string, type: string, name: string }

const form = reactive({ environment: 'production' as 'sandbox' | 'production', profileId: null as string | null, token: '', feedStartsOn: '' })
watchEffect(() => {
  if (data.value) Object.assign(form, { environment: data.value.settings.environment, profileId: data.value.settings.profileId, token: '', feedStartsOn: data.value.feed?.startsOn ?? '' })
})
const editingToken = ref(false)
const busy = ref(false)
const error = ref('')
const profiles = ref<Profile[]>([])

async function save() {
  busy.value = true
  error.value = ''
  try {
    const res = await $fetch<{ ok: boolean, profiles: Profile[] }>('/api/integrations/wise', {
      method: 'PUT', body: { environment: form.environment, profileId: form.profileId, token: form.token || undefined, feedStartsOn: form.feedStartsOn || undefined }
    })
    profiles.value = res.profiles
    if (!res.ok) {
      error.value = 'Choose which Wise profile pays the bills.'
      return
    }
    editingToken.value = false
    form.token = ''
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: 'Connected to Wise', color: 'success' })
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save'
  }
  finally {
    busy.value = false
  }
}

const confirmRemove = ref(false)
async function disconnect() {
  busy.value = true
  try {
    await $fetch('/api/integrations/wise', { method: 'DELETE' })
    confirmRemove.value = false
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: 'Disconnected from Wise', color: 'success' })
  }
  finally {
    busy.value = false
  }
}

const money = (c: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(c / 100)
</script>

<template>
  <UCard class="max-w-2xl">
    <template #header>
      <div class="flex items-center justify-between gap-3">
        <div>
          <h2 class="font-semibold">
            Wise international payments
          </h2>
          <p class="text-sm text-muted">
            Pay foreign vendors in USD or in their own currency from your Wise USD balance. Wise's rate and fee are shown before you pay, and the fee goes on the client's matter as its own line.
          </p>
        </div>
        <UBadge v-if="data!.ready && data!.settings.environment === 'sandbox'" color="warning" variant="subtle" label="Sandbox" />
        <UBadge v-else-if="data!.ready" color="success" variant="subtle" label="Ready to pay" />
        <UBadge v-else-if="data!.connected" color="warning" variant="subtle" label="Finish setup" />
        <UBadge v-else color="neutral" variant="subtle" label="Not set up" />
      </div>
    </template>

    <form class="space-y-5" @submit.prevent="save">
      <UFormField label="Mode">
        <URadioGroup
          v-model="form.environment"
          orientation="horizontal"
          :items="[{ label: 'Real payments', value: 'production' }, { label: 'Sandbox (no real money)', value: 'sandbox' }]"
        />
      </UFormField>

      <div v-if="data!.connected && !editingToken" class="flex items-center gap-3 text-sm">
        <span class="flex-1 text-muted">
          Connected as {{ data!.accountLabel }}. Token ends {{ data!.tokenHint }}. Saved encrypted.
        </span>
        <UButton color="neutral" variant="outline" size="xs" label="Change token" @click="editingToken = true" />
      </div>
      <UFormField v-else label="API token" help="In Wise: Settings, Developer tools, API tokens. Choose full access; a read-only token can't pay.">
        <UInput v-model="form.token" type="password" autocomplete="off" spellcheck="false" class="w-full font-mono" :placeholder="data!.connected ? 'Leave blank to keep the saved token' : ''" />
      </UFormField>

      <UFormField v-if="profiles.length > 1" label="Pays from the profile">
        <USelect
          :model-value="form.profileId ?? undefined"
          :items="profiles.map(p => ({ label: `${p.name} (${p.type.toLowerCase()})`, value: p.id }))"
          placeholder="Choose the business profile" class="w-full"
          @update:model-value="v => form.profileId = (v as string) ?? null"
        />
      </UFormField>

      <div v-if="data!.ready" class="rounded-md border border-default p-3 text-sm space-y-1">
        <div class="flex justify-between gap-3">
          <span class="text-muted">Wise USD balance, at Wise</span>
          <span class="font-medium tabular-nums">{{ data!.balanceCents != null ? money(data!.balanceCents) : '—' }}</span>
        </div>
        <div class="flex justify-between gap-3">
          <span class="text-muted">The same balance in the books ({{ data!.booksAccount }})</span>
          <span class="font-medium tabular-nums">{{ data!.booksCents != null ? money(data!.booksCents) : '—' }}</span>
        </div>
        <p v-if="data!.balanceCents != null && data!.booksCents != null && data!.balanceCents !== data!.booksCents" class="text-warning">
          These differ by {{ money(Math.abs(data!.balanceCents - data!.booksCents)) }}. A top-up from Chase not yet filed on the Bank tab, or a payment made in Wise itself, usually explains it.
        </p>
        <p class="text-muted">
          Wise activity on this balance comes in to the Bank tab every two hours<template v-if="data!.feed?.lastSyncedAt"> (last {{ new Date(data!.feed.lastSyncedAt).toLocaleString() }})</template>. Payments made here and top-ups already filed from Chase are matched for you; anything else waits there to be filed.
        </p>
        <UFormField label="Bring in Wise activity from" help="Leave it at the day the books' Wise balance starts, so nothing earlier comes in twice.">
          <UInput v-model="form.feedStartsOn" type="date" class="w-48" />
        </UFormField>
        <p class="text-muted">
          To top up, send money from Chase to your Wise USD account details. On the Bank tab, a Chase line mentioning "WISE" is filed as a transfer to this balance by a rule made for you.
        </p>
      </div>
      <UAlert v-if="data!.problem" color="warning" variant="subtle" :title="data!.problem" />
      <UAlert v-if="error" color="error" variant="subtle" :title="error" />
      <div class="flex flex-wrap gap-2">
        <UButton type="submit" :label="data!.connected ? 'Save' : 'Connect'" :loading="busy" />
        <UButton v-if="editingToken" color="neutral" variant="ghost" label="Cancel" @click="editingToken = false" />
        <template v-if="data!.connected">
          <UButton v-if="!confirmRemove" color="error" variant="ghost" label="Disconnect" @click="confirmRemove = true" />
          <UButton v-else color="error" variant="soft" label="Yes, disconnect and forget the token" :loading="busy" @click="disconnect" />
        </template>
      </div>
    </form>
  </UCard>
</template>
