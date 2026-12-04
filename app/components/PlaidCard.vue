<script setup lang="ts">
import { formatCents } from '#shared/practice'

/**
 * Plaid brings bank and card transactions in by itself. Step 1 saves Plaid's
 * keys; step 2 signs in at the bank through Plaid Link; step 3 ties each
 * account at the bank to one of ours and says from which day lines come in.
 */
const toast = useToast()
const { data, refresh } = await useFetch('/api/integrations/plaid')
const { data: bank } = await useFetch('/api/bank')

const form = reactive({ environment: 'sandbox' as 'sandbox' | 'production', clientId: '', secret: '' })
watchEffect(() => {
  if (data.value) form.environment = data.value.settings.environment
})
const editingKeys = ref(false)
const busy = ref<string | null>(null)
const error = ref('')
const failed = (e: any, fallback: string) => e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || fallback

async function saveKeys() {
  busy.value = 'keys'
  error.value = ''
  try {
    const r = await $fetch('/api/integrations/plaid', { method: 'PUT', body: { environment: form.environment, clientId: form.clientId || undefined, secret: form.secret || undefined } })
    if (r.removed) {
      toast.add({
        title: `Disconnected ${r.removed} bank${r.removed === 1 ? '' : 's'} from the other mode${r.removedLines ? ` and removed ${r.removedLines} test line${r.removedLines === 1 ? '' : 's'}` : ''}. Connect the bank again.`,
        description: r.warnings.length ? r.warnings.join(' ') : undefined,
        color: 'warning'
      })
    }
    form.clientId = ''
    form.secret = ''
    editingKeys.value = false
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: 'Plaid accepted the keys', color: 'success' })
  }
  catch (e: any) {
    error.value = failed(e, 'Could not save')
  }
  finally {
    busy.value = null
  }
}

// Plaid Link is Plaid's own sign-in window. Its script is loaded only when it is needed.
let linkScript: Promise<void> | null = null
function loadLink() {
  linkScript ??= new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js'
    s.onload = () => resolve()
    s.onerror = () => {
      linkScript = null
      reject(new Error('Plaid\'s sign-in window could not be loaded. Check the internet connection.'))
    }
    document.head.appendChild(s)
  })
  return linkScript
}

async function openLink(itemId?: string) {
  busy.value = itemId ?? 'link'
  try {
    const [{ linkToken }] = await Promise.all([
      $fetch('/api/integrations/plaid/link-token', { method: 'POST', body: { itemId } }),
      loadLink()
    ])
    const handler = (window as any).Plaid.create({
      token: linkToken,
      onSuccess: async (publicToken: string, metadata: any) => {
        try {
          if (itemId) {
            // Signing in again keeps the same connection; just check it now.
            await $fetch('/api/bank/feed/sync', { method: 'POST' })
            toast.add({ title: 'Signed in again. Transactions will keep coming in.', color: 'success' })
          }
          else {
            await $fetch('/api/integrations/plaid/exchange', { method: 'POST', body: { publicToken, institutionName: metadata?.institution?.name ?? null } })
            toast.add({ title: `Connected ${metadata?.institution?.name ?? 'the bank'}`, description: 'Now choose which of our accounts each one feeds.', color: 'success' })
          }
          await refresh()
          await refreshNuxtData('integrations')
        }
        catch (e: any) {
          toast.add({ title: failed(e, 'Could not finish connecting'), color: 'error' })
        }
        finally {
          busy.value = null
        }
      },
      onExit: (err: any) => {
        busy.value = null
        if (err) toast.add({ title: err.display_message || err.error_message || 'The bank sign-in was not finished', color: 'warning' })
      }
    })
    handler.open()
  }
  catch (e: any) {
    busy.value = null
    toast.add({ title: failed(e, e?.message || 'Could not open Plaid'), color: 'error' })
  }
}

/** Select menus cannot hold an empty value, so "not tied" has a name of its own. */
const NONE = 'none'
const ourAccounts = computed(() => [
  { label: 'Don\'t bring in', value: NONE },
  ...(bank.value?.accounts ?? []).map(a => ({ label: a.name, value: a.id }))
])
const draft = reactive<Record<string, { bankAccountId: string, startsOn: string }>>({})
watchEffect(() => {
  for (const c of data.value?.connections ?? []) {
    for (const a of c.accounts) draft[a.id] ??= { bankAccountId: a.bankAccountId ?? NONE, startsOn: a.startsOn ?? '' }
  }
})
const dirty = (a: { id: string, bankAccountId: string | null, startsOn: string | null }) =>
  draft[a.id] && (draft[a.id]!.bankAccountId !== (a.bankAccountId ?? NONE) || (draft[a.id]!.bankAccountId !== NONE && draft[a.id]!.startsOn !== (a.startsOn ?? '')))

async function tie(a: { id: string, name: string }) {
  busy.value = a.id
  try {
    const d = draft[a.id]!
    const tied = d.bankAccountId !== NONE
    const after = await $fetch(`/api/integrations/plaid/accounts/${a.id}`, { method: 'PUT', body: { bankAccountId: tied ? d.bankAccountId : null, startsOn: tied ? d.startsOn || null : null } })
    draft[a.id] = { bankAccountId: after.bankAccountId ?? NONE, startsOn: after.startsOn ?? '' }
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: after.bankAccountId ? `${a.name} now feeds the Bank tab from ${date(after.startsOn)}` : `${a.name} no longer feeds the Bank tab`, color: 'success' })
  }
  catch (e: any) {
    toast.add({ title: failed(e, 'Could not save'), color: 'error' })
  }
  finally {
    busy.value = null
  }
}

async function syncNow() {
  busy.value = 'sync'
  try {
    const r = await $fetch('/api/bank/feed/sync', { method: 'POST' })
    toast.add({
      title: r.added ? `Brought in ${r.added} new line${r.added === 1 ? '' : 's'}` : 'Nothing new from the bank',
      description: r.problems.length ? r.problems.join(' ') : undefined,
      color: r.problems.length ? 'warning' : 'success'
    })
    await refresh()
    await refreshNuxtData('integrations')
  }
  catch (e: any) {
    toast.add({ title: failed(e, 'Plaid did not answer'), color: 'error' })
  }
  finally {
    busy.value = null
  }
}

const confirmRemove = ref<string | null>(null)
async function removeConnection(id: string) {
  busy.value = `rm-${id}`
  try {
    const r = await $fetch(`/api/integrations/plaid/items/${id}`, { method: 'DELETE' })
    confirmRemove.value = null
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: r.removedLines ? `Disconnected and removed ${r.removedLines} test line${r.removedLines === 1 ? '' : 's'}` : 'Disconnected. Lines already brought in stay on the Bank tab.', description: r.warning ?? undefined, color: r.warning ? 'warning' : 'success' })
  }
  finally {
    busy.value = null
  }
}
async function forgetAll() {
  busy.value = 'forget'
  try {
    await $fetch('/api/integrations/plaid', { method: 'DELETE' })
    confirmRemove.value = null
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: 'Plaid disconnected and keys forgotten', color: 'success' })
  }
  finally {
    busy.value = null
  }
}

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string | null | undefined) => d ? day.format(new Date(`${d}T00:00:00Z`)) : 'the start'
</script>

<template>
  <UCard class="max-w-3xl">
    <template #header>
      <div class="flex items-center justify-between gap-3">
        <div>
          <h2 class="font-semibold">
            Bank feed (Plaid)
          </h2>
          <p class="text-sm text-muted">
            Brings Chase transactions onto the Bank tab by themselves, a few times a day. Read-only: nothing here can move money.
          </p>
        </div>
        <UBadge v-if="data!.configured && data!.settings.environment === 'sandbox'" color="warning" variant="subtle" label="Sandbox" />
        <UBadge v-else-if="data!.connections.some(c => c.status !== 'ok' || c.environment !== data!.settings.environment)" color="error" variant="subtle" label="Needs attention" />
        <UBadge v-else-if="data!.connections.length" color="success" variant="subtle" label="Connected" />
        <UBadge v-else-if="data!.configured" color="warning" variant="subtle" label="No bank yet" />
        <UBadge v-else color="neutral" variant="subtle" label="Not set up" />
      </div>
    </template>

    <div class="space-y-6">
      <!-- 1. Keys -->
      <section class="space-y-3">
        <div class="flex items-center gap-2">
          <UIcon :name="data!.configured ? 'i-lucide-circle-check' : 'i-lucide-circle'" :class="data!.configured ? 'text-success' : 'text-muted'" class="size-4" />
          <h3 class="font-medium">
            1. Plaid keys
          </h3>
        </div>
        <div v-if="data!.configured && !editingKeys" class="flex items-center gap-3 ml-6">
          <span class="text-sm text-muted flex-1">
            {{ data!.settings.environment === 'sandbox' ? 'Sandbox' : 'Real bank data' }}. Client ID ends {{ data!.clientIdHint }}; secret saved and encrypted<span v-if="data!.connectedAt"> since {{ when.format(new Date(data!.connectedAt)) }}</span>.
          </span>
          <UButton color="neutral" variant="outline" size="xs" label="Change" @click="editingKeys = true" />
        </div>
        <form v-else class="space-y-3 ml-6" @submit.prevent="saveKeys">
          <p class="text-sm text-muted">
            From the Plaid dashboard, under Developers, Keys. Sandbox and Production each have their own secret.
          </p>
          <UFormField label="Mode">
            <URadioGroup
              v-model="form.environment"
              orientation="horizontal"
              :items="[{ label: 'Sandbox (Plaid\'s test bank)', value: 'sandbox' }, { label: 'Real bank data', value: 'production' }]"
            />
          </UFormField>
          <UFormField label="Client ID" :help="data!.configured ? 'Leave empty to keep the saved one.' : undefined">
            <UInput v-model="form.clientId" autocomplete="off" spellcheck="false" class="w-full font-mono" />
          </UFormField>
          <UFormField :label="`${form.environment === 'sandbox' ? 'Sandbox' : 'Production'} secret`" :help="data!.configured && form.environment === data!.settings.environment ? 'Leave empty to keep the saved one.' : undefined">
            <UInput v-model="form.secret" type="password" autocomplete="off" class="w-full font-mono" />
          </UFormField>
          <UAlert v-if="error" color="error" variant="subtle" :title="error" />
          <div class="flex gap-2">
            <UButton type="submit" label="Save" :loading="busy === 'keys'" />
            <UButton v-if="editingKeys" color="neutral" variant="ghost" label="Cancel" @click="editingKeys = false; error = ''" />
          </div>
          <p v-if="data!.connections.length && form.environment !== data!.settings.environment" class="text-xs text-warning">
            Banks connected in {{ data!.settings.environment === 'sandbox' ? 'Sandbox' : 'real-data mode' }} do not work in the other mode, so saving disconnects them. Sandbox test lines not yet dealt with are removed too. Then connect the bank again.
          </p>
        </form>
      </section>

      <!-- 2. Banks -->
      <section v-if="data!.configured" class="space-y-3">
        <div class="flex items-center gap-2">
          <UIcon :name="data!.connections.length ? 'i-lucide-circle-check' : 'i-lucide-circle'" :class="data!.connections.length ? 'text-success' : 'text-muted'" class="size-4" />
          <h3 class="font-medium flex-1">
            2. Connect the bank, then choose what each account feeds
          </h3>
        </div>
        <p v-if="!data!.connections.length" class="text-sm text-muted ml-6">
          Plaid opens Chase's own sign-in page. Choose only the firm's accounts there: operating, IOLTA and the firm card.
          <template v-if="data!.settings.environment === 'sandbox'">
            In Sandbox, pick any bank and sign in as <code class="font-mono">user_good</code> / <code class="font-mono">pass_good</code>.
          </template>
        </p>

        <div v-for="c in data!.connections" :key="c.id" class="ml-6 rounded-lg border border-default">
          <div class="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-default">
            <UIcon name="i-lucide-landmark" class="text-muted" />
            <span class="font-medium">{{ c.institutionName }}</span>
            <UBadge v-if="c.environment !== data!.settings.environment" color="error" variant="subtle" size="sm" :label="c.environment === 'sandbox' ? 'Sandbox connection' : 'Made in another mode'" />
            <UBadge v-else-if="c.status === 'login_required'" color="error" variant="subtle" size="sm" label="Sign in again" />
            <UBadge v-else-if="c.status === 'error'" color="warning" variant="subtle" size="sm" label="Last check failed" />
            <span class="text-xs text-muted flex-1">{{ c.lastSyncedAt ? `Checked ${when.format(new Date(c.lastSyncedAt))}` : 'Waiting for the first transactions from Plaid' }}</span>
            <UButton v-if="c.status === 'login_required' && c.environment === data!.settings.environment" size="xs" icon="i-lucide-log-in" label="Reconnect" :loading="busy === c.id" @click="openLink(c.id)" />
            <UButton v-if="confirmRemove !== c.id" size="xs" color="error" variant="ghost" label="Disconnect" @click="confirmRemove = c.id" />
            <UButton v-else size="xs" color="error" variant="soft" label="Yes, disconnect" :loading="busy === `rm-${c.id}`" @click="removeConnection(c.id)" />
          </div>
          <p v-if="c.environment !== data!.settings.environment" class="px-4 pt-2 text-xs text-error">
            This connection was made in {{ c.environment === 'sandbox' ? 'Sandbox' : 'the other mode' }} and cannot work with {{ data!.settings.environment === 'production' ? 'real bank data' : 'Sandbox' }}. Disconnect it, then press Connect the bank.<template v-if="c.environment === 'sandbox'"> Its test lines not yet dealt with are removed with it.</template>
          </p>
          <p v-else-if="c.lastError && c.status !== 'ok'" class="px-4 pt-2 text-xs text-error">
            {{ c.lastError }}
          </p>
          <div class="divide-y divide-default">
            <div v-for="a in c.accounts" :key="a.id" class="grid gap-3 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_13rem_9.5rem_auto] sm:items-end">
              <div class="min-w-0">
                <div class="font-medium truncate">
                  {{ a.name }}
                </div>
                <div class="text-xs text-muted">
                  <span v-if="a.mask">··{{ a.mask }} · </span>{{ a.subtype || a.type }}<template v-if="a.currentCents != null">
                    · bank says {{ formatCents(a.currentCents) }}
                  </template><template v-if="a.pendingCount">
                    · {{ a.pendingCount }} pending
                  </template>
                </div>
              </div>
              <UFormField label="Feeds" size="xs">
                <USelect v-model="draft[a.id]!.bankAccountId" :items="ourAccounts" class="w-full" :aria-label="`Our account fed by ${a.name}`" />
              </UFormField>
              <UFormField label="Starting" size="xs" :help="draft[a.id]!.bankAccountId !== NONE && !draft[a.id]!.startsOn ? 'Day after the last line' : undefined">
                <UInput v-model="draft[a.id]!.startsOn" type="date" :disabled="draft[a.id]!.bankAccountId === NONE" class="w-full" :aria-label="`First day to bring in for ${a.name}`" />
              </UFormField>
              <UButton size="sm" label="Save" :disabled="!dirty(a)" :loading="busy === a.id" @click="tie(a)" />
            </div>
          </div>
        </div>

        <div class="ml-6 flex flex-wrap gap-2">
          <UButton icon="i-lucide-plug" :label="data!.connections.length ? 'Connect another bank' : 'Connect the bank'" :color="data!.connections.length ? 'neutral' : 'primary'" :variant="data!.connections.length ? 'outline' : 'solid'" :loading="busy === 'link'" @click="openLink()" />
          <UButton v-if="data!.connections.length" color="neutral" variant="outline" icon="i-lucide-refresh-cw" label="Check for transactions now" :loading="busy === 'sync'" @click="syncNow" />
          <span class="flex-1" />
          <UButton v-if="confirmRemove !== 'all'" color="error" variant="ghost" label="Remove Plaid" @click="confirmRemove = 'all'" />
          <UButton v-else color="error" variant="soft" label="Yes, disconnect everything and forget the keys" :loading="busy === 'forget'" @click="forgetAll" />
        </div>
        <p class="ml-6 text-xs text-muted">
          The app asks Plaid for new transactions every two hours. Posted lines land on the Bank tab to review, as if from a file; a line already brought in from a file for the same day and amount is not added twice. Pending ones are shown there but cannot be entered until they post.
        </p>
      </section>
    </div>
  </UCard>
</template>
