<script setup lang="ts">
import { formatCents, parseDollars } from '#shared/practice'

definePageMeta({ area: 'settings' })

const toast = useToast()
const { data, refresh } = await useFetch('/api/rates/exceptions')
const failed = (e: any, fallback: string) => toast.add({ title: e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || fallback, color: 'error' })

// Standard rate
const standard = computed(() => data.value?.standardCents ?? null)
const amount = ref('')
watch(standard, v => amount.value = v == null ? '' : (v / 100).toFixed(2), { immediate: true })
const savingStandard = ref(false)
async function saveStandard() {
  const cents = parseDollars(amount.value)
  if (!cents) return void toast.add({ title: 'Enter your standard hourly rate', color: 'error' })
  savingStandard.value = true
  try {
    await $fetch('/api/rates/standard', { method: 'PUT', body: { cents } })
    await refresh()
    toast.add({ title: `Standard rate is now ${formatCents(cents)}`, color: 'success' })
  }
  catch (e) {
    failed(e, 'Could not save the rate')
  }
  finally {
    savingStandard.value = false
  }
}

// Clients with their own rate
const { data: contactData } = await useFetch('/api/contacts', { query: { limit: 5000 } })
const added = ref<{ id: string, displayName: string }[]>([])
const contacts = computed(() => [...(contactData.value?.rows ?? []).map(c => ({ id: c.id, displayName: c.displayName })), ...added.value])
const newClient = ref<string | undefined>()
const newRate = ref('')
const savingClient = ref<string | null>(null)
async function saveClient(clientId: string, cents: number | null) {
  savingClient.value = clientId
  try {
    await $fetch('/api/rates/client', { method: 'PUT', body: { clientId, cents } })
    await refresh()
    return true
  }
  catch (e) {
    failed(e, 'Could not save the rate')
    return false
  }
  finally {
    savingClient.value = null
  }
}
async function addClient() {
  const cents = parseDollars(newRate.value)
  if (!newClient.value || cents == null) return void toast.add({ title: 'Choose a client and enter their rate', color: 'error' })
  if (await saveClient(newClient.value, cents)) {
    newClient.value = undefined
    newRate.value = ''
  }
}

// Matters with their own rate
const showClosed = ref(false)
const q = ref('')
const rows = computed(() => (data.value?.matters ?? []).filter(m =>
  (showClosed.value || !m.isClosed)
  && `${m.clientName} ${m.title} ${m.number}`.toLowerCase().includes(q.value.trim().toLowerCase())))
const closedCount = computed(() => (data.value?.matters ?? []).filter(m => m.isClosed).length)
const ticked = ref<Set<string>>(new Set())
/** Only rows on screen count, so a filter never hides something about to change. */
const chosen = computed(() => rows.value.filter(m => ticked.value.has(m.id)))
const all = computed(() => rows.value.length > 0 && chosen.value.length === rows.value.length)
function tick(ids: string[], on: boolean) {
  const next = new Set(ticked.value)
  for (const id of ids) {
    if (on) next.add(id)
    else next.delete(id)
  }
  ticked.value = next
}
const confirming = ref(false)
const clearing = ref(false)
async function follow() {
  clearing.value = true
  try {
    const r = await $fetch('/api/rates/follow', { method: 'POST', body: { matterIds: chosen.value.map(m => m.id) } })
    ticked.value = new Set()
    await refresh()
    confirming.value = false
    toast.add({ title: `${r.changed} ${r.changed === 1 ? 'matter now follows' : 'matters now follow'} the client or standard rate`, color: 'success' })
  }
  catch (e) {
    failed(e, 'Could not change the matters')
  }
  finally {
    clearing.value = false
  }
}
</script>

<template>
  <UDashboardPanel id="rates">
    <template #header>
      <AppNavbar title="Billing rates" />
    </template>
    <template #body>
      <div v-if="data" class="max-w-4xl space-y-6">
        <p class="text-sm text-muted">
          A matter uses its own hourly rate if it has one, then its client's, then your standard rate. A change applies to time you enter from then on. Time already entered and invoices keep their rate.
        </p>

        <UCard>
          <form class="flex flex-wrap items-end gap-3" @submit.prevent="saveStandard">
            <UFormField label="Standard hourly rate">
              <UInput v-model="amount" inputmode="decimal" placeholder="0.00" class="w-44">
                <template #leading>
                  <span class="text-muted">$</span>
                </template>
              </UInput>
            </UFormField>
            <UButton type="submit" label="Save" :loading="savingStandard" />
          </form>
          <p class="mt-2 text-sm text-muted">
            Used for every client and matter without a rate of its own.
          </p>
        </UCard>

        <UCard :ui="{ body: 'p-0 sm:p-0' }">
          <template #header>
            <h2 class="font-semibold">
              Clients with their own rate
            </h2>
          </template>
          <ul v-if="data.clients.length" class="divide-y divide-default">
            <li v-for="c in data.clients" :key="c.id" class="flex items-center gap-3 px-4 py-2.5 text-sm">
              <NuxtLink :to="`/contacts/${c.id}`" class="flex-1 truncate font-medium text-highlighted hover:underline">{{ c.name }}</NuxtLink>
              <span class="tabular-nums">{{ formatCents(c.rateCents!) }}</span>
              <UButton color="neutral" variant="ghost" size="xs" label="Use standard rate" :loading="savingClient === c.id" @click="saveClient(c.id, null)" />
            </li>
          </ul>
          <p v-else class="px-4 py-4 text-sm text-muted">
            None yet. Every client follows your standard rate.
          </p>
          <form class="flex flex-wrap items-center gap-2 border-t border-default px-4 py-3" @submit.prevent="addClient">
            <PickOrAdd v-model="newClient" kind="client" :items="contacts" label-key="displayName" placeholder="Choose a client" icon="i-lucide-search" virtualize class="w-full sm:w-72" @created="c => added.push({ id: c.id, displayName: c.label })" />
            <UInput v-model="newRate" inputmode="decimal" placeholder="0.00" class="w-32" aria-label="Rate for this client">
              <template #leading>
                <span class="text-muted">$</span>
              </template>
            </UInput>
            <UButton type="submit" color="neutral" variant="outline" label="Set client rate" />
          </form>
        </UCard>

        <UCard :ui="{ body: 'p-0 sm:p-0' }">
          <template #header>
            <div class="flex flex-wrap items-center gap-3">
              <div class="flex-1 min-w-60">
                <h2 class="font-semibold">
                  Matters with their own rate
                </h2>
                <p class="text-sm text-muted">
                  Tick the ones that should follow the client or standard rate. Leave your exceptions unticked.
                </p>
              </div>
              <UButton color="neutral" variant="outline" :label="chosen.length ? `Remove own rate (${chosen.length})` : 'Remove own rate'" :disabled="!chosen.length" @click="confirming = true" />
            </div>
          </template>
          <div class="flex flex-wrap items-center gap-4 border-b border-default px-4 py-2">
            <UCheckbox :model-value="all ? true : chosen.length ? 'indeterminate' : false" label="All shown" :disabled="!rows.length" @update:model-value="v => tick(rows.map(m => m.id), v === true)" />
            <UInput v-model="q" icon="i-lucide-search" placeholder="Filter by client or matter" class="w-full sm:w-60" />
            <USwitch v-if="closedCount" v-model="showClosed" size="sm" :label="`Include closed (${closedCount})`" />
            <span class="ml-auto text-sm text-muted">{{ rows.length }} shown</span>
          </div>
          <div v-if="rows.length" class="overflow-x-auto"><table class="w-full min-w-[32rem] text-sm">
            <thead class="bg-elevated/50 text-left text-muted">
              <tr>
                <th class="w-10" />
                <th class="py-2 pr-3 font-medium">
                  Matter
                </th>
                <th class="py-2 px-3 font-medium text-right">
                  Own rate
                </th>
                <th class="py-2 pl-3 pr-4 font-medium text-right">
                  Without it
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-for="m in rows" :key="m.id">
                <td class="pl-4">
                  <UCheckbox :model-value="ticked.has(m.id)" :aria-label="`${m.clientName}, ${m.title}`" @update:model-value="v => tick([m.id], v === true)" />
                </td>
                <td class="py-2 pr-3">
                  <NuxtLink :to="`/matters/${m.id}`" class="font-medium text-highlighted hover:underline">{{ m.title }}</NuxtLink>
                  <div class="text-xs text-muted">
                    {{ m.clientName }}<template v-if="m.isClosed"> · Closed</template>
                  </div>
                </td>
                <td class="py-2 px-3 text-right tabular-nums">
                  {{ formatCents(m.rateCents!) }}
                </td>
                <td class="py-2 pl-3 pr-4 text-right tabular-nums text-muted">
                  <template v-if="m.clientRateCents != null">
                    {{ formatCents(m.clientRateCents) }} <span class="text-xs">client</span>
                  </template>
                  <template v-else-if="standard != null">
                    {{ formatCents(standard) }} <span class="text-xs">standard</span>
                  </template>
                  <template v-else>
                    Not set
                  </template>
                </td>
              </tr>
            </tbody>
          </table></div>
          <p v-else class="px-4 py-4 text-sm text-muted">
            {{ data.matters.length ? 'Nothing matches.' : 'None. Every matter follows its client or your standard rate.' }}
          </p>
        </UCard>
      </div>

      <UModal v-model:open="confirming" title="Remove these matters' own rates?" :description="`${chosen.length} ${chosen.length === 1 ? 'matter' : 'matters'} will follow the client's rate or your standard rate from now on, including when you change it.`">
        <template #body>
          <ul class="max-h-72 overflow-y-auto space-y-1 text-sm">
            <li v-for="m in chosen" :key="m.id" class="flex gap-3">
              <span class="flex-1 truncate">{{ m.clientName }} · {{ m.title }}</span>
              <span class="tabular-nums text-muted">{{ formatCents(m.rateCents!) }} to {{ (m.clientRateCents ?? standard) == null ? 'none' : formatCents((m.clientRateCents ?? standard)!) }}</span>
            </li>
          </ul>
          <div class="mt-4 flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" label="Cancel" @click="confirming = false" />
            <UButton label="Remove own rate" :loading="clearing" @click="follow" />
          </div>
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
