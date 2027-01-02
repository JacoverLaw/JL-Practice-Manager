<script setup lang="ts">
definePageMeta({ area: 'settings' })

interface Preview {
  phrase: string
  deletes: { label: string, count: number }[]
  total: number
  notInClio: { contacts: number, matters: number, mattersWithNotion: number, time: number, expenses: number, invoices: number }
  carried: { matters: number, notionPages: number }
  feedAccounts: number
}

const toast = useToast()
const { data: preview, refresh } = await useFetch<Preview>('/api/reset')

const phrase = ref('')
const backedUp = ref(false)
const moveFeed = ref(true)
const feedStartsOn = ref('2027-01-01')
const busy = ref(false)
const error = ref('')
const done = ref<{ deleted: Record<string, number>, carried: number } | null>(null)

const n = (x: number) => x.toLocaleString()
const notInClio = computed(() => {
  const x = preview.value?.notInClio
  if (!x) return []
  return [
    x.contacts && `${n(x.contacts)} contacts`,
    x.matters && `${n(x.matters)} matters${x.mattersWithNotion ? ` (${n(x.mattersWithNotion)} with a Notion page)` : ''}`,
    x.time && `${n(x.time)} time entries`,
    x.expenses && `${n(x.expenses)} expenses`,
    x.invoices && `${n(x.invoices)} invoices`
  ].filter(Boolean) as string[]
})
const ready = computed(() => backedUp.value && phrase.value.trim() === preview.value?.phrase && (!moveFeed.value || /^\d{4}-\d{2}-\d{2}$/.test(feedStartsOn.value)))

async function run() {
  busy.value = true
  error.value = ''
  try {
    done.value = await $fetch('/api/reset', {
      method: 'POST',
      body: { phrase: phrase.value, backedUp: true, bankFeedStartsOn: preview.value?.feedAccounts && moveFeed.value ? feedStartsOn.value : null }
    })
    phrase.value = ''
    backedUp.value = false
    await refresh()
    toast.add({ title: 'Records cleared', color: 'success' })
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not start fresh. Nothing was deleted.'
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Start fresh" />
    </template>
    <template #body>
      <div class="max-w-3xl space-y-6">
        <p class="text-sm text-muted">
          Clears the contacts, matters and money records so you can make one clean copy from Clio. Your settings and connections stay as they are.
        </p>

        <UAlert
          v-if="done"
          color="success"
          variant="subtle"
          title="The records are cleared"
          description="Next, go to Integrations and copy from Clio. Matters will take back their numbers and Notion pages."
          :actions="[{ label: 'Go to Integrations', to: '/settings/integrations', color: 'neutral', variant: 'outline' }]"
        />

        <div class="grid gap-4 md:grid-cols-2">
          <UCard>
            <template #header>
              <h2 class="font-semibold">
                Deleted
              </h2>
            </template>
            <dl class="space-y-1 text-sm">
              <div v-for="d in preview?.deletes" :key="d.label" class="flex justify-between">
                <dt>{{ d.label }}</dt>
                <dd class="tabular-nums" :class="d.count ? '' : 'text-dimmed'">
                  {{ n(d.count) }}
                </dd>
              </div>
            </dl>
          </UCard>
          <UCard>
            <template #header>
              <h2 class="font-semibold">
                Kept
              </h2>
            </template>
            <ul class="space-y-1 text-sm list-disc pl-5">
              <li>Users, passwords and two-step sign-in</li>
              <li>Invoice settings, logo, email templates and packages</li>
              <li>Chart of accounts, bank accounts and bank rules</li>
              <li>Connections: Clio, Chase feed, Confido, Notion, Google, BILL, email</li>
              <li v-if="done">
                Matter numbers and Notion pages, set aside until the next copy from Clio
              </li>
              <li v-else>
                Matter numbers and Notion pages for {{ n(preview?.carried.matters ?? 0) }} matters from Clio ({{ n(preview?.carried.notionPages ?? 0) }} with a Notion page), put back by the next copy from Clio
              </li>
              <li>The audit log, and the next matter and invoice numbers</li>
            </ul>
          </UCard>
        </div>

        <UAlert
          v-if="notInClio.length"
          color="warning"
          variant="subtle"
          title="Made here, not in Clio"
          :description="`These were entered in this app and are not in Clio, so the next copy from Clio cannot bring them back: ${notInClio.join(', ')}.`"
        />

        <UCard v-if="preview?.total">
          <div class="space-y-4">
            <div v-if="preview.feedAccounts" class="space-y-2">
              <UCheckbox v-model="moveFeed" label="Start the bank feed again from a date" description="Lines the bank has already sent from that day on come back to the Bank tab for review. Earlier ones stay out." />
              <UFormField v-if="moveFeed" label="Bank feed starts on" class="max-w-48">
                <UInput v-model="feedStartsOn" type="date" class="w-full" />
              </UFormField>
            </div>
            <UCheckbox v-model="backedUp" label="A backup of the database was taken today" description="This cannot be undone from inside the app. The backup is the only way back." />
            <UFormField :label="`Type ${preview.phrase} to confirm`" class="max-w-xs">
              <UInput v-model="phrase" autocomplete="off" class="w-full" />
            </UFormField>
            <UAlert v-if="error" color="error" variant="subtle" :title="error" />
            <UButton color="error" icon="i-lucide-trash-2" :label="`Delete ${n(preview.total)} records and start fresh`" :disabled="!ready" :loading="busy" @click="run" />
          </div>
        </UCard>
        <p v-else-if="!done" class="text-sm text-muted">
          There is nothing to clear.
        </p>
      </div>
    </template>
  </UDashboardPanel>
</template>
