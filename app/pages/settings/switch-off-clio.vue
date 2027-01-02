<script setup lang="ts">
import { formatCents } from '#shared/practice'

definePageMeta({ area: 'settings' })

interface Status {
  today: string
  cutoverDay: string
  lastClioDay: string
  started: boolean
  lastImport: { at: string | null, done: boolean }
  invoiceNumber: { highestClio: number | null, next: number, done: boolean }
  trust: { cents: number, matters: number }
  opening: { date: string | null, done: boolean, entriesBefore: number }
  lock: { through: string | null, done: boolean }
  importOff: boolean
}

const toast = useToast()
const { user } = useUserSession()
const isOwner = computed(() => user.value?.role === 'owner')
const { data: s, refresh } = await useFetch<Status>('/api/cutover')

const busy = ref('')
const error = ref('')
const day = (d: string) => new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`))
const when = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' })

async function act(name: string, call: () => Promise<unknown>, done: string) {
  busy.value = name
  error.value = ''
  try {
    await call()
    await refresh()
    toast.add({ title: done, color: 'success' })
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'That did not work. Nothing was changed.'
  }
  finally {
    busy.value = ''
  }
}
const continueNumbers = () => act('number', () => $fetch('/api/cutover/invoice-number', { method: 'POST' }), 'Invoice numbering continues from Clio')
const closeBooks = () => act('lock', () => $fetch('/api/accounting/lock', { method: 'PUT', body: { through: s.value!.lastClioDay } }), 'The books are closed')
const setImport = (off: boolean) => act('import', () => $fetch('/api/cutover/clio-import', { method: 'PUT', body: { off } }), off ? 'Copying from Clio is switched off' : 'Copying from Clio is back on')

const doneCount = computed(() => s.value ? [s.value.lastImport.done, s.value.invoiceNumber.done, s.value.opening.done, s.value.lock.done, s.value.importOff].filter(Boolean).length : 0)
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Switch off Clio" />
    </template>
    <template #body>
      <div v-if="s" class="max-w-3xl space-y-4">
        <p class="text-sm text-muted">
          The steps for moving from Clio to this app for good, in order. {{ day(s.lastClioDay) }} is the last day in Clio and the books here begin on {{ day(s.cutoverDay) }}. Everything before that stays as a record and is never entered in the books.
        </p>

        <UAlert
          v-if="!s.started"
          color="neutral"
          variant="subtle"
          icon="i-lucide-calendar-clock"
          :title="`These steps are for ${day(s.cutoverDay)} or the days after`"
          description="Until then, keep working in Clio and copy from Clio whenever you want to look at current figures here."
        />
        <UAlert
          v-else-if="doneCount === 5"
          color="success"
          variant="subtle"
          icon="i-lucide-check-circle"
          title="The move is finished"
          description="Keep Clio Accounting until the 2026 tax return and 1099s are done."
        />
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />

        <UCard>
          <CutoverStep :n="1" title="Copy from Clio one last time" :done="s.lastImport.done">
            <p>
              After your last entry in Clio, copy everything across once more.
            </p>
            <p class="text-sm text-muted">
              {{ s.lastImport.at ? `Last copied ${when.format(new Date(s.lastImport.at))}.` : 'Nothing has been copied yet.' }}
            </p>
            <template #actions>
              <UButton to="/settings/integrations" color="neutral" variant="outline" label="Copy from Clio" />
            </template>
          </CutoverStep>
        </UCard>

        <UCard>
          <CutoverStep :n="2" title="Check the copy against Clio">
            <p>
              Compare unpaid invoices, unbilled work and yearly totals with Clio. Sort out any difference before going on.
            </p>
            <template #actions>
              <UButton to="/settings/clio-check" color="neutral" variant="outline" label="Check against Clio" />
            </template>
          </CutoverStep>
        </UCard>

        <UCard>
          <CutoverStep :n="3" title="Continue invoice numbers from Clio" :done="s.invoiceNumber.done">
            <p v-if="s.invoiceNumber.highestClio == null">
              No numbered invoices have come from Clio. The next invoice here will be {{ s.invoiceNumber.next }}.
            </p>
            <p v-else>
              The highest invoice from Clio is {{ s.invoiceNumber.highestClio }}. The next invoice here will be {{ s.invoiceNumber.next }}.
            </p>
            <template v-if="!s.invoiceNumber.done" #actions>
              <UButton color="neutral" variant="outline" :label="`Start at ${s.invoiceNumber.highestClio! + 1}`" :loading="busy === 'number'" :disabled="!isOwner" @click="continueNumbers" />
            </template>
          </CutoverStep>
        </UCard>

        <UCard>
          <CutoverStep :n="4" title="Confirm client trust funds" :done="s.trust.cents === 0 ? undefined : true">
            <p v-if="s.trust.cents === 0">
              This app holds no client trust funds. If Clio also shows $0.00 in trust on {{ day(s.lastClioDay) }}, there is nothing to do. If a client does have money in trust, record it as a deposit on their matter dated {{ day(s.cutoverDay) }}.
            </p>
            <p v-else>
              This app holds {{ formatCents(s.trust.cents) }} in trust across {{ s.trust.matters }} {{ s.trust.matters === 1 ? 'matter' : 'matters' }}. Make sure that equals Clio's trust balance on {{ day(s.lastClioDay) }} and the IOLTA statement.
            </p>
            <template #actions>
              <UButton to="/trust" color="neutral" variant="outline" label="Open Trust" />
            </template>
          </CutoverStep>
        </UCard>

        <UCard>
          <CutoverStep :n="5" title="Enter opening balances" :done="s.opening.done">
            <p>
              Take Clio Accounting's balance sheet for {{ day(s.lastClioDay) }} and type what each account held: bank, card, and anything owed. Date it {{ day(s.cutoverDay) }}. Unpaid invoices are not entered; on cash basis they become income when the money arrives.
            </p>
            <p v-if="s.opening.done" class="text-sm text-muted">
              Opening balances are recorded, dated {{ day(s.opening.date!) }}.
            </p>
            <p v-if="s.opening.entriesBefore" class="text-warning">
              {{ s.opening.entriesBefore }} {{ s.opening.entriesBefore === 1 ? 'entry in the books is' : 'entries in the books are' }} dated before {{ day(s.cutoverDay) }}. The books here should begin on that day. If these are from trying things out, clear them before closing the period; invoices, vendor bills and their payments stay.
            </p>
            <p>
              Vendor bills Clio Accounting still shows as unpaid under Funds Out: if the cost is on a matter, it came across with the copy, so do not enter it again. Tick it under Accounts payable, Add from Clio costs.
            </p>
            <template #actions>
              <UButton to="/accounting" color="neutral" variant="outline" label="Open Accounting" />
              <UButton to="/accounting?tab=bills" color="neutral" variant="outline" label="Accounts payable" />
              <UButton v-if="s.opening.entriesBefore && isOwner" to="/settings/clear-books" color="neutral" variant="outline" label="Clear the 2026 books" />
            </template>
          </CutoverStep>
        </UCard>

        <UCard>
          <CutoverStep :n="6" :title="`Close the books through ${day(s.lastClioDay)}`" :done="s.lock.done">
            <p>
              Stops anything from being entered in the books with a 2026 date, so 2026 stays in Clio Accounting alone. Payments recorded on older invoices from now on must carry a 2027 date.
            </p>
            <p v-if="s.lock.through" class="text-sm text-muted">
              The books are closed through {{ day(s.lock.through) }}.
            </p>
            <template v-if="!s.lock.done" #actions>
              <UButton color="neutral" variant="outline" label="Close the books" :loading="busy === 'lock'" :disabled="!isOwner || !s.started" @click="closeBooks" />
              <span v-if="!s.started" class="text-sm text-muted">Available from {{ day(s.cutoverDay) }}.</span>
            </template>
          </CutoverStep>
        </UCard>

        <UCard>
          <CutoverStep :n="7" title="Switch off copying from Clio" :done="s.importOff">
            <p>
              Once you start working here, a copy from Clio could overwrite records with Clio's older version. Switching it off prevents that. The check against Clio keeps working, and you can switch copying back on here.
            </p>
            <template #actions>
              <UButton v-if="!s.importOff" color="neutral" variant="outline" label="Switch off copying" :loading="busy === 'import'" :disabled="!isOwner" @click="setImport(true)" />
              <UButton v-else color="neutral" variant="outline" label="Switch copying back on" :loading="busy === 'import'" :disabled="!isOwner" @click="setImport(false)" />
            </template>
          </CutoverStep>
        </UCard>

        <UCard>
          <HistoryPlCard :n="8" />
        </UCard>
      </div>
    </template>
  </UDashboardPanel>
</template>
