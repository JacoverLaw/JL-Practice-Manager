<script setup lang="ts">
import { formatCents } from '#shared/practice'

definePageMeta({ area: 'settings' })

interface Preview {
  phrase: string
  cutoverDay: string
  entries: number
  bankLines: number
  reconciliations: number
  unreviewed: number
  inTransit: { date: string, memo: string, account: string, amountCents: number }[]
  blockers: string[]
}
interface Done { entries: number, bankLines: number, reconciliations: number, paymentsKept: number, billPaymentsKept: number }

const toast = useToast()
const { data: preview, error: loadError, refresh } = await useFetch<Preview>('/api/reset/books')

const phrase = ref('')
const backedUp = ref(false)
const busy = ref(false)
const error = ref('')
const done = ref<Done | null>(null)

const day = (d: string) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`))
const count = (x: number, one: string, many: string) => `${x.toLocaleString()} ${x === 1 ? one : many}`
const total = computed(() => preview.value ? preview.value.entries + preview.value.bankLines + preview.value.reconciliations : 0)
const ready = computed(() => backedUp.value && phrase.value.trim() === preview.value?.phrase && !preview.value?.blockers.length)

async function run() {
  busy.value = true
  error.value = ''
  try {
    done.value = await $fetch<Done>('/api/reset/books', { method: 'POST', body: { phrase: phrase.value, backedUp: true } })
    phrase.value = ''
    backedUp.value = false
    await refresh()
    toast.add({ title: 'The 2026 books are cleared', color: 'success' })
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not clear the 2026 books. Nothing was deleted.'
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Clear the 2026 books" />
    </template>
    <template #body>
      <UAlert v-if="loadError" color="error" variant="subtle" :title="(loadError.data as { statusMessage?: string } | undefined)?.statusMessage || 'This could not be loaded.'" />
      <div v-else-if="preview" class="max-w-3xl space-y-6">
        <p class="text-sm text-muted">
          Deletes the trial entries dated before {{ day(preview.cutoverDay) }} so the books here begin that day. 2026 stays in Clio Accounting. Do this before entering opening balances, or after: entries dated {{ day(preview.cutoverDay) }} or later are not touched.
        </p>

        <UAlert
          v-if="done"
          color="success"
          variant="subtle"
          title="The 2026 books are cleared"
          :description="`Deleted ${count(done.entries, 'books entry', 'books entries')} and ${count(done.bankLines, 'bank line', 'bank lines')}. ${count(done.paymentsKept, 'invoice payment', 'invoice payments')} and ${count(done.billPaymentsKept, 'vendor bill payment', 'vendor bill payments')} were kept without an entry.`"
          :actions="[{ label: 'Back to Switch off Clio', to: '/settings/switch-off-clio', color: 'neutral', variant: 'outline' }]"
        />

        <div class="grid gap-4 md:grid-cols-2">
          <UCard>
            <template #header>
              <h2 class="font-semibold">
                Deleted
              </h2>
            </template>
            <dl class="space-y-1 text-sm">
              <div v-for="[label, x] in ([['Books entries', preview.entries], ['Bank lines', preview.bankLines], ['Bank reconciliations', preview.reconciliations]] as const)" :key="label" class="flex justify-between">
                <dt>{{ label }}</dt>
                <dd class="tabular-nums" :class="x ? '' : 'text-dimmed'">
                  {{ x.toLocaleString() }}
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
              <li>Clients, matters, time and expenses</li>
              <li>Invoices, with their payments and write-offs</li>
              <li>Vendor bills and their payments</li>
              <li>Everything dated {{ day(preview.cutoverDay) }} or later</li>
              <li>Bank connections, which will bring in lines from {{ day(preview.cutoverDay) }} on</li>
            </ul>
          </UCard>
        </div>

        <UAlert v-for="b in preview.blockers" :key="b" color="error" variant="subtle" title="The 2026 books cannot be cleared yet" :description="b" />

        <UAlert
          v-if="preview.unreviewed"
          color="warning"
          variant="subtle"
          :title="`${count(preview.unreviewed, 'bank line has', 'bank lines have')} not been reviewed`"
          description="If one of them paid a vendor bill or an invoice, record that on the Bank tab first. Once the lines are deleted, the bill or invoice would still show as owed."
          :actions="[{ label: 'Open Bank', to: '/accounting?tab=bank', color: 'neutral', variant: 'outline' }]"
        />

        <UCard v-if="preview.inTransit.length">
          <template #header>
            <h2 class="font-semibold">
              Not yet seen at the bank
            </h2>
          </template>
          <div class="space-y-3 text-sm">
            <p>
              These were recorded in 2026 and have no bank line yet. Keep this list. Make sure Clio Accounting's 2026 closing balances already count them, so the opening balances do too. When one reaches the bank in 2027, set its line aside on the Bank tab instead of entering it, or it will be counted twice.
            </p>
            <div v-for="(t, i) in preview.inTransit" :key="i" class="flex justify-between gap-4">
              <span>{{ day(t.date) }} · {{ t.memo }} <span class="text-muted">({{ t.account }})</span></span>
              <span class="tabular-nums">{{ formatCents(t.amountCents) }}</span>
            </div>
          </div>
        </UCard>

        <UCard v-if="total">
          <div class="space-y-4">
            <UCheckbox v-model="backedUp" label="A backup of the database was taken today" description="This cannot be undone from inside the app. The backup is the only way back." />
            <UFormField :label="`Type ${preview.phrase} to confirm`" class="max-w-xs">
              <UInput v-model="phrase" autocomplete="off" class="w-full" />
            </UFormField>
            <UAlert v-if="error" color="error" variant="subtle" :title="error" />
            <UButton color="error" icon="i-lucide-trash-2" label="Clear the 2026 books" :disabled="!ready" :loading="busy" @click="run" />
          </div>
        </UCard>
        <p v-else-if="!done" class="text-sm text-muted">
          There is nothing dated before {{ day(preview.cutoverDay) }} to clear.
        </p>
      </div>
    </template>
  </UDashboardPanel>
</template>
