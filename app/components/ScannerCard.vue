<script setup lang="ts">
/** The Anthropic API key Claude reads receipts and vendor invoices with, and answers Ask your books questions with. */
const toast = useToast()
const { data, refresh } = await useFetch('/api/integrations/anthropic')
const apiKey = ref('')
const editing = ref(false)
const busy = ref(false)
const error = ref('')

async function save() {
  busy.value = true
  error.value = ''
  try {
    await $fetch('/api/integrations/anthropic', { method: 'PUT', body: { apiKey: apiKey.value } })
    apiKey.value = ''
    editing.value = false
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: 'Claude is ready', color: 'success' })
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
    await $fetch('/api/integrations/anthropic', { method: 'DELETE' })
    confirmRemove.value = false
    await refresh()
    await refreshNuxtData('integrations')
    toast.add({ title: 'Claude turned off', color: 'success' })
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
            Claude: receipt scanning and Ask your books
          </h2>
          <p class="text-sm text-muted">
            On an expense, attach a receipt or vendor invoice and press Scan: Claude reads it and fills in the date, amount, vendor, description and category for you to check.
            Under Ask your books, type a question such as "what did we spend on USPTO fees this year?" and Claude looks it up, read only.
            Data goes to Anthropic only when you press Scan or ask a question, and Anthropic does not train on what is sent through its API.
          </p>
        </div>
        <UBadge v-if="data!.connected" color="success" variant="subtle" label="Ready" />
        <UBadge v-else color="neutral" variant="subtle" label="Not set up" />
      </div>
    </template>

    <form class="space-y-5" @submit.prevent="save">
      <div v-if="!data!.connected || editing" class="space-y-3">
        <ol class="text-sm text-muted list-decimal ml-4 space-y-1">
          <li>
            Sign in at <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noopener" class="text-primary hover:underline">platform.claude.com</a>
            (a Claude Console account, separate from your claude.ai plan) and add a little credit under Billing. A scan costs about a cent or two; a question usually costs a few cents.
          </li>
          <li>Under API keys, create a key named "JL Practice Manager" and paste it here.</li>
        </ol>
        <UFormField label="Anthropic API key">
          <UInput v-model="apiKey" type="password" autocomplete="off" spellcheck="false" class="w-full font-mono" placeholder="sk-ant-…" />
        </UFormField>
      </div>
      <div v-else class="flex items-center gap-3">
        <span class="text-sm text-muted flex-1">
          Key saved and encrypted (ends {{ data!.keyHint }})<span v-if="data!.connectedAt"> since {{ when.format(new Date(data!.connectedAt)) }}</span>.
        </span>
        <UButton color="neutral" variant="outline" size="xs" label="Replace" @click="editing = true" />
      </div>

      <UAlert v-if="error" color="error" variant="subtle" :title="error" />

      <div class="flex items-center gap-2">
        <template v-if="data!.connected">
          <UButton v-if="!confirmRemove" color="error" variant="ghost" label="Turn off" @click="confirmRemove = true" />
          <UButton v-else color="error" variant="soft" label="Yes, forget the key" :loading="busy" @click="disconnect" />
        </template>
        <span class="flex-1" />
        <UButton v-if="editing" color="neutral" variant="ghost" label="Cancel" @click="editing = false; apiKey = ''" />
        <UButton v-if="!data!.connected || editing" type="submit" label="Check and save" :loading="busy" :disabled="!apiKey" />
      </div>
    </form>
  </UCard>
</template>
