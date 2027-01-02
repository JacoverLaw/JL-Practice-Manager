<script setup lang="ts">
import { formatCents } from '#shared/practice'
import type { ImportSummary } from '~~/server/utils/clioImport'

/** Copy contacts and matters from Clio: look first, then import. */
const toast = useToast()
const { data: status, refresh } = await useFetch('/api/clio/import')

const preview = ref<ImportSummary | null>(null)
const busy = ref<'preview' | 'run' | null>(null)
const error = ref('')

const message = (e: any, fallback: string) => {
  const detail = e?.data?.data?.clioMessage
  return [e?.data?.statusMessage || fallback, detail].filter(Boolean).join(': ')
}

async function look() {
  busy.value = 'preview'
  error.value = ''
  try {
    preview.value = await $fetch<ImportSummary>('/api/clio/import/preview', { method: 'POST' })
  }
  catch (e: any) {
    error.value = message(e, 'Could not read from Clio')
  }
  finally {
    busy.value = null
  }
}

async function run() {
  busy.value = 'run'
  error.value = ''
  try {
    const done = await $fetch<{ summary: ImportSummary }>('/api/clio/import/run', { method: 'POST' })
    preview.value = null
    await refresh()
    await refreshNuxtData('integrations')
    const s = done.summary
    toast.add({
      title: 'Import finished',
      description: `Added ${adding(s)}.`,
      color: 'success'
    })
  }
  catch (e: any) {
    error.value = message(e, 'The import did not finish, and nothing was saved')
  }
  finally {
    busy.value = null
  }
}

type Counts = Pick<ImportSummary, 'contacts' | 'matters' | 'time' | 'expenses'> & { invoices?: ImportSummary['invoices'] }
/** How many matters get an hourly rate from this import. */
const ratesSet = (s: Pick<ImportSummary, 'matters'>) => (s.matters.rates?.matter ?? 0) + (s.matters.rates?.time ?? 0) + (s.matters.rates?.usual ?? 0)

/** "835 contacts, 157 matters and 2,410 time entries", naming only what there is. */
function adding(s: Counts) {
  const parts = [
    [s.contacts.create, 'contact', 'contacts'],
    [s.matters.create, 'matter', 'matters'],
    [s.time?.create ?? 0, 'time entry', 'time entries'],
    [s.expenses?.create ?? 0, 'expense', 'expenses'],
    [s.invoices?.create ?? 0, 'invoice', 'invoices']
  ].filter(p => p[0]).map(([n, one, many]) => `${Number(n).toLocaleString()} ${n === 1 ? one : many}`)
  if (!parts.length) return 'nothing new'
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
}
const refreshed = (s: Counts) => s.contacts.update + s.matters.update + (s.time?.update ?? 0) + (s.expenses?.update ?? 0) + (s.invoices?.update ?? 0)

const willChange = computed(() => {
  const s = preview.value
  if (!s) return 0
  return s.contacts.create + s.contacts.link + s.contacts.update + s.matters.create + s.matters.update + s.parties.add
    + s.time.create + s.time.update + s.expenses.create + s.expenses.update + s.invoices.create + s.invoices.update
})
const rows = computed(() => {
  const s = preview.value
  if (!s) return []
  return [
    { label: 'Contacts', inClio: s.contacts.inClio, add: s.contacts.create, match: s.contacts.link, update: s.contacts.update, same: s.contacts.unchanged, skip: s.contacts.skip },
    { label: 'Matters', inClio: s.matters.inClio, add: s.matters.create, match: 0, update: s.matters.update, same: s.matters.unchanged, skip: s.matters.skip },
    { label: 'Time entries', inClio: s.time.inClio, add: s.time.create, match: 0, update: s.time.update, same: s.time.unchanged, skip: s.time.skip },
    { label: 'Expenses', inClio: s.expenses.inClio, add: s.expenses.create, match: 0, update: s.expenses.update, same: s.expenses.unchanged, skip: s.expenses.skip },
    { label: 'Invoices', inClio: s.invoices.inClio, add: s.invoices.create, match: 0, update: s.invoices.update, same: s.invoices.unchanged, skip: s.invoices.skip }
  ]
})
const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
</script>

<template>
  <UCard class="max-w-2xl">
    <template #header>
      <h2 class="font-semibold">
        Copy contacts, matters, time and expenses from Clio
      </h2>
      <p class="text-sm text-muted">
        Look first to see what would come across. Nothing is saved until you press Import, and nothing in Clio is changed.
      </p>
    </template>

    <div class="space-y-4">
      <p v-if="status?.last" class="text-sm">
        Last import {{ when.format(new Date(status.last.at)) }}:
        added {{ adding(status.last.summary) }}, refreshed {{ refreshed(status.last.summary) }}.
      </p>

      <UAlert v-if="error" color="error" variant="subtle" :title="error" />

      <template v-if="preview">
        <div class="overflow-x-auto rounded-lg border border-default">
          <table class="w-full text-sm">
            <thead class="bg-elevated/50 text-muted">
              <tr>
                <th class="px-3 py-2 text-left font-medium" />
                <th class="px-3 py-2 text-right font-medium">
                  In Clio
                </th>
                <th class="px-3 py-2 text-right font-medium">
                  To add
                </th>
                <th class="px-3 py-2 text-right font-medium">
                  Matched by name
                </th>
                <th class="px-3 py-2 text-right font-medium">
                  To refresh
                </th>
                <th class="px-3 py-2 text-right font-medium">
                  Already current
                </th>
                <th class="px-3 py-2 text-right font-medium">
                  Left out
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-for="r in rows" :key="r.label">
                <td class="px-3 py-2 font-medium">
                  {{ r.label }}
                </td>
                <td class="px-3 py-2 text-right tabular-nums">
                  {{ r.inClio }}
                </td>
                <td class="px-3 py-2 text-right tabular-nums font-medium text-highlighted">
                  {{ r.add }}
                </td>
                <td class="px-3 py-2 text-right tabular-nums">
                  {{ r.match }}
                </td>
                <td class="px-3 py-2 text-right tabular-nums">
                  {{ r.update }}
                </td>
                <td class="px-3 py-2 text-right tabular-nums">
                  {{ r.same }}
                </td>
                <td class="px-3 py-2 text-right tabular-nums" :class="r.skip ? 'text-warning' : ''">
                  {{ r.skip }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="preview.parties.add" class="text-sm text-muted">
          {{ preview.parties.add }} related contacts will be attached to their matters.
        </p>

        <UAlert
          v-if="preview.expenses.fromTime"
          color="neutral"
          variant="subtle"
          icon="i-lucide-arrow-right-left"
          :title="`${preview.expenses.fromTime.toLocaleString()} expenses were filed as time by an earlier import. Importing moves them to expenses and removes the mistaken time entries.`"
        />

        <p v-if="ratesSet(preview) || preview.matters.rates?.none" class="text-sm">
          <template v-if="ratesSet(preview)">
            Hourly rates for <span class="font-medium">{{ ratesSet(preview).toLocaleString() }} matters</span>:
            {{ preview.matters.rates!.matter.toLocaleString() }} from the rate set on the matter in Clio,
            {{ preview.matters.rates!.time.toLocaleString() }} from the matter's latest time entry,
            {{ preview.matters.rates!.usual.toLocaleString() }} from your usual rate.
            A rate already set here is not changed.
          </template>
          <span v-if="preview.matters.rates?.none" class="text-muted"> {{ preview.matters.rates.none.toLocaleString() }} matters have no rate in Clio; set those on the matter.</span>
        </p>

        <div v-if="preview.invoices.create || preview.invoices.update || preview.invoices.notIssued" class="text-sm space-y-1">
          <p v-if="preview.invoices.create || preview.invoices.update">
            Invoices to copy: <span class="font-medium">{{ preview.invoices.unpaid.toLocaleString() }} unpaid</span>
            with <span class="font-medium">{{ formatCents(preview.invoices.outstandingCents) }}</span> outstanding,
            {{ preview.invoices.paid.toLocaleString() }} paid<span v-if="preview.invoices.void">, {{ preview.invoices.void.toLocaleString() }} void</span>.
            They keep their Clio numbers. Compare the outstanding figure with Clio before relying on it.
          </p>
          <p v-if="preview.invoices.payments || preview.invoices.credits">
            With them come <span class="font-medium">{{ (preview.invoices.payments ?? 0).toLocaleString() }} payments</span><span v-if="preview.invoices.credits">
              and <span class="font-medium">{{ preview.invoices.credits.toLocaleString() }} credit notes or write-offs</span> ({{ formatCents(preview.invoices.creditCents ?? 0) }})</span>.
            None of them are entered in the books.
          </p>
          <p v-if="preview.invoices.lumped" class="text-muted">
            On {{ preview.invoices.lumped.toLocaleString() }} invoices Clio's payments add up to more than Clio shows as paid, so each of those shows one amount paid instead.
          </p>
          <p v-if="preview.writtenOff" class="text-muted">
            {{ preview.writtenOff.toLocaleString() }} time entries and expenses were written off in Clio before billing. They are copied, and are not offered for billing.
          </p>
          <p v-if="preview.invoices.notIssued" class="text-muted">
            {{ preview.invoices.notIssued.toLocaleString() }} draft or unapproved Clio bills are not copied; their time and expenses stay unbilled here.
          </p>
        </div>
        <div v-if="preview.time.create || preview.expenses.create" class="text-sm space-y-1">
          <p v-if="preview.time.create">
            Time to add: <span class="font-medium">{{ preview.time.addHours.toLocaleString() }} hours</span>,
            of which {{ preview.time.addUnbilledHours.toLocaleString() }} hours ({{ formatCents(preview.time.addUnbilledCents) }}) are billable and not yet billed in Clio.
          </p>
          <p v-if="preview.expenses.create">
            Expenses to add: <span class="font-medium">{{ formatCents(preview.expenses.addCents) }}</span>,
            of which {{ formatCents(preview.expenses.addUnbilledCents) }} is billable and not yet billed in Clio.
          </p>
          <p class="text-muted">
            Compare these with Clio's own totals before importing. Work already billed in Clio is marked so it is never billed again here.
          </p>
        </div>
        <UAlert
          v-if="preview.timekeepers > 1"
          color="warning"
          variant="subtle"
          icon="i-lucide-users"
          :title="`The time belongs to ${preview.timekeepers} different people in Clio. All of it will be filed under you.`"
        />

        <UAlert
          v-for="n in preview.notes"
          :key="n"
          color="warning"
          variant="subtle"
          icon="i-lucide-info"
          :title="n"
        />

        <div v-if="preview.samples.matters.length">
          <h3 class="text-sm font-medium mb-1">
            First matters to add
          </h3>
          <ul class="text-sm divide-y divide-default rounded-lg border border-default">
            <li v-for="(m, i) in preview.samples.matters" :key="i" class="flex items-center gap-3 px-3 py-1.5">
              <span class="truncate max-w-56">{{ m.client }}</span>
              <span class="flex-1 truncate text-muted">{{ m.title }}</span>
              <UBadge color="neutral" variant="subtle" size="sm" :label="m.status" />
            </li>
          </ul>
        </div>
        <div v-if="preview.samples.contacts.length">
          <h3 class="text-sm font-medium mb-1">
            First contacts to add
          </h3>
          <ul class="text-sm divide-y divide-default rounded-lg border border-default">
            <li v-for="c in preview.samples.contacts" :key="c.name + c.email" class="flex items-center gap-3 px-3 py-1.5">
              <UIcon :name="c.type === 'company' ? 'i-lucide-building-2' : 'i-lucide-user'" class="size-4 text-muted shrink-0" />
              <span class="flex-1 truncate">{{ c.name }}<span v-if="c.company" class="text-muted"> · {{ c.company }}</span></span>
              <span class="text-muted truncate max-w-56">{{ c.email }}</span>
            </li>
          </ul>
        </div>

        <UCollapsible v-if="preview.problemCount">
          <UButton color="warning" variant="link" class="px-0" trailing-icon="i-lucide-chevron-down" :label="`${preview.problemCount} left out. Show why`" />
          <template #content>
            <ul class="mt-2 text-sm space-y-1">
              <li v-for="(p, i) in preview.problems" :key="i">
                <span class="font-medium">{{ p.label }}</span>
                <span class="text-muted"> · {{ p.reason }}</span>
              </li>
              <li v-if="preview.problemCount > preview.problems.length" class="text-muted">
                and {{ preview.problemCount - preview.problems.length }} more.
              </li>
            </ul>
          </template>
        </UCollapsible>
      </template>

      <div class="flex flex-wrap gap-2">
        <UButton
          :color="preview ? 'neutral' : 'primary'"
          :variant="preview ? 'outline' : 'solid'"
          icon="i-lucide-eye"
          :label="preview ? 'Look again' : 'Look at what would be imported'"
          :loading="busy === 'preview'"
          :disabled="busy === 'run'"
          @click="look"
        />
        <UButton
          v-if="preview && willChange"
          icon="i-lucide-download"
          :label="preview.contacts.create + preview.matters.create + preview.time.create + preview.expenses.create + preview.invoices.create ? `Import ${adding(preview)}` : 'Import the changes'"
          :loading="busy === 'run'"
          :disabled="busy === 'preview'"
          @click="run"
        />
        <span v-else-if="preview" class="self-center text-sm text-muted">Everything in Clio is already here.</span>
      </div>
      <p v-if="busy" class="text-xs text-muted">
        Reading from Clio. A large account can take a minute or two.
      </p>
    </div>
  </UCard>
</template>
