<script setup lang="ts">
import { formatCents, parseDollars } from '#shared/practice'
import { formatHours, parseDuration } from '#shared/time'
import { PAYMENT_METHODS, invoiceState } from '#shared/billing'
import { formatForeign } from '#shared/currency'
import type { EmailKind } from '#shared/invoiceSettings'

definePageMeta({ area: 'billing' })

const route = useRoute()
const toast = useToast()
const { data, refresh, error } = await useFetch(() => `/api/invoices/${route.params.id}`)
if (error.value) throw createError({ statusCode: 404, statusMessage: 'Invoice not found', fatal: true })

const { data: terms } = await useFetch('/api/settings/invoice', { key: 'invoice-settings' })

const inv = computed(() => data.value!.invoice)
const isDraft = computed(() => inv.value.status === 'draft')
const balance = computed(() => inv.value.totalCents - inv.value.paidCents)
const state = computed(() => invoiceState({ ...inv.value, sentAt: data.value!.emails.find(e => e.kind === 'invoice' && e.status === 'sent')?.at ?? null }, today()))
const base = computed(() => `/api/invoices/${inv.value.id}`)

type Line = NonNullable<typeof data.value>['lines'][number]
const groups = computed(() => [
  { key: 'flat_fee', title: 'Fees', lines: data.value!.lines.filter(l => l.kind === 'flat_fee') },
  { key: 'time', title: 'Time', lines: data.value!.lines.filter(l => l.kind === 'time') },
  { key: 'expense', title: 'Expenses', lines: data.value!.lines.filter(l => l.kind === 'expense') },
  { key: 'adjustment', title: 'Adjustments', lines: data.value!.lines.filter(l => l.kind === 'adjustment') }
].filter(g => g.lines.length))

const busy = ref(false)
/** Runs one change, shows what went wrong if it fails, and reloads either way. */
async function act(fn: () => Promise<unknown>, done?: string) {
  busy.value = true
  try {
    await fn()
    if (done) toast.add({ title: done, color: 'success' })
    return true
  }
  catch (e: any) {
    toast.add({ title: e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'That did not work', color: 'error' })
    return false
  }
  finally {
    busy.value = false
    await refresh()
  }
}

// Details (dates, note, discount)
const details = reactive({ issuedOn: '', dueOn: '', notes: '', discount: '', discountNote: '' })
watchEffect(() => {
  details.issuedOn = inv.value.issuedOn ?? ''
  details.dueOn = inv.value.dueOn ?? ''
  details.notes = inv.value.notes ?? ''
  details.discount = inv.value.discountCents ? (inv.value.discountCents / 100).toFixed(2) : ''
  details.discountNote = inv.value.discountNote ?? ''
})
function saveDetails() {
  const discountCents = details.discount.trim() ? parseDollars(details.discount) : 0
  if (discountCents == null) return toast.add({ title: 'Enter the discount as an amount, like 150.00', color: 'error' })
  return act(() => $fetch(base.value, {
    method: 'PATCH',
    body: { issuedOn: details.issuedOn || null, dueOn: details.dueOn || null, notes: details.notes || null, discountCents, discountNote: details.discountNote || null }
  }))
}

// Editing a line
const editing = ref<Line | null>(null)
const lineForm = reactive({ description: '', hours: '', rate: '', amount: '' })
function editLine(line: Line) {
  editing.value = line
  lineForm.description = line.description
  lineForm.hours = line.minutes ? formatHours(line.minutes) : ''
  lineForm.rate = line.rateCents != null ? (line.rateCents / 100).toFixed(2) : ''
  lineForm.amount = (line.amountCents / 100).toFixed(2)
}
async function saveLine() {
  const line = editing.value!
  const body: Record<string, unknown> = { description: lineForm.description }
  if (line.kind === 'time') {
    const minutes = parseDuration(lineForm.hours)
    const rateCents = lineForm.rate.trim() ? parseDollars(lineForm.rate) : null
    if (!minutes) return toast.add({ title: 'Enter the time, like 1.5 or 1:30', color: 'error' })
    if (lineForm.rate.trim() && rateCents == null) return toast.add({ title: 'Enter the rate as an amount', color: 'error' })
    Object.assign(body, { minutes, rateCents })
  }
  else {
    const negative = line.kind === 'adjustment' && lineForm.amount.trim().startsWith('-')
    const cents = parseDollars(lineForm.amount.replace(/^\s*-/, ''))
    if (!cents) return toast.add({ title: 'Enter an amount', color: 'error' })
    body.amountCents = negative ? -cents : cents
  }
  if (await act(() => $fetch(`${base.value}/lines/${line.id}`, { method: 'PATCH', body }))) editing.value = null
}
const removeLine = (line: Line) => act(() => $fetch(`${base.value}/lines/${line.id}`, { method: 'DELETE' }),
  line.kind === 'time' || line.kind === 'expense' ? 'Taken off this invoice. It is back among unbilled work.' : 'Line removed')

// Adding a fee or a credit
const adding = ref<'flat_fee' | 'credit' | null>(null)
const addForm = reactive({ description: '', amount: '' })
function openAdd(kind: 'flat_fee' | 'credit') {
  adding.value = kind
  addForm.description = ''
  addForm.amount = ''
}
async function saveAdd() {
  const cents = parseDollars(addForm.amount)
  if (!cents) return toast.add({ title: 'Enter an amount', color: 'error' })
  const body = adding.value === 'credit'
    ? { kind: 'adjustment', description: addForm.description, amountCents: -cents }
    : { kind: 'flat_fee', description: addForm.description, amountCents: cents }
  if (await act(() => $fetch(`${base.value}/lines`, { method: 'POST', body }))) adding.value = null
}

// Issue, discard, void
const issueNow = () => act(() => $fetch(`${base.value}/issue`, { method: 'POST', body: { today: today() } }), 'Invoice issued')
// Costs whose vendor is not paid yet are checked before the invoice goes out.
const unpaid = computed(() => data.value?.unpaidCosts ?? [])
const anyEstimated = computed(() => unpaid.value.some(c => c.estimated))
const confirmIssue = ref(false)
function issue() {
  if (unpaid.value.length) confirmIssue.value = true
  else issueNow()
}
const vendorBill = ref<string | null>(null)
const vendorBillOpen = ref(false)
function openVendorBill(id: string) {
  vendorBill.value = id
  vendorBillOpen.value = true
}
async function issueAnyway() {
  confirmIssue.value = false
  await issueNow()
}
const confirmDiscard = ref(false)
async function discard() {
  busy.value = true
  try {
    await $fetch(base.value, { method: 'DELETE' })
    toast.add({ title: 'Draft discarded', color: 'success' })
    await navigateTo('/billing')
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Could not discard the draft', color: 'error' })
  }
  finally {
    busy.value = false
  }
}
const voiding = ref(false)
const voidReason = ref('')
async function doVoid() {
  if (await act(() => $fetch(`${base.value}/void`, { method: 'POST', body: { reason: voidReason.value } }), 'Invoice voided')) voiding.value = false
}

// Email
const emailing = ref(false)
const emailKind = ref<EmailKind>('invoice')
function openEmail(kind: EmailKind) {
  emailKind.value = kind
  emailing.value = true
}
const sentInvoice = computed(() => data.value!.emails.some(e => e.kind === 'invoice' && e.status === 'sent'))
const emailMenu = computed(() => [[
  { label: sentInvoice.value ? 'Email the invoice again' : 'Email the invoice', icon: 'i-lucide-send', onSelect: () => openEmail('invoice') },
  ...(inv.value.status === 'issued' ? [{ label: 'Send a reminder', icon: 'i-lucide-bell', onSelect: () => openEmail('reminder') }] : []),
  ...(inv.value.paidCents > 0 ? [{ label: 'Email a payment receipt', icon: 'i-lucide-receipt', onSelect: () => openEmail('receipt') }] : [])
]])
const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const KIND_LABEL: Record<string, string> = { invoice: 'Invoice', reminder: 'Reminder', receipt: 'Receipt' }
const reading = ref<NonNullable<typeof data.value>['emails'][number] | null>(null)

// LEDES file for a client's billing portal
const ledesOpen = ref(false)

// Payments
const paying = ref(false)
const payForm = reactive({ receivedOn: today(), amount: '', method: 'check' as typeof PAYMENT_METHODS[number]['value'], reference: '' })
function openPay() {
  payForm.receivedOn = today()
  payForm.amount = (balance.value / 100).toFixed(2)
  payForm.reference = ''
  paying.value = true
  loadTrust()
}
// What the matter holds in trust, shown when paying from trust.
const trustCents = ref<number | null>(null)
async function loadTrust() {
  trustCents.value = null
  try {
    trustCents.value = (await $fetch('/api/trust/transactions', { query: { matterId: inv.value.matterId, limit: 1 } })).balanceCents
  }
  catch {
    // Without access to trust the payment form still works for other methods.
  }
}
function payFromTrust() {
  payForm.method = 'trust'
  payForm.amount = (Math.min(balance.value, trustCents.value ?? 0) / 100).toFixed(2)
}
async function savePay() {
  const amountCents = parseDollars(payForm.amount)
  if (!amountCents) return toast.add({ title: 'Enter the amount received', color: 'error' })
  const ok = await act(() => $fetch(`${base.value}/payments`, { method: 'POST', body: { receivedOn: payForm.receivedOn, amountCents, method: payForm.method, reference: payForm.reference || null } }), 'Payment recorded')
  if (ok) paying.value = false
}
// Write-offs
const writingOff = ref(false)
const writeOff = reactive({ amount: '', reason: '' })
function openWriteOff() {
  writeOff.amount = (balance.value / 100).toFixed(2)
  writeOff.reason = ''
  writingOff.value = true
}
async function doWriteOff() {
  const amountCents = parseDollars(writeOff.amount)
  if (!amountCents || amountCents <= 0) return toast.add({ title: 'Enter the amount to write off, like 150.00', color: 'error' })
  if (await act(() => $fetch(`${base.value}/write-offs`, { method: 'POST', body: { amountCents, reason: writeOff.reason } }), 'Written off')) writingOff.value = false
}
const removeWriteOff = (id: string) => act(() => $fetch(`${base.value}/write-offs/${id}`, { method: 'DELETE' }), 'Write-off removed')

const removePayment = (id: string) => act(() => $fetch(`/api/payments/${id}`, { method: 'DELETE' }), 'Payment removed')

// Paying online (Confido)
const link = computed(() => data.value!.paymentLink)
const openLink = computed(() => link.value?.status === 'open' ? link.value : null)
const canPayOnline = computed(() => inv.value.status === 'issued' && balance.value > 0)
const linkStale = computed(() => !!openLink.value && openLink.value.amountCents < balance.value)
const makeLink = () => act(() => $fetch(`${base.value}/payment-link`, { method: 'POST' }), openLink.value ? 'Payment link updated' : 'Payment link made')
const removeLink = () => act(() => $fetch(`${base.value}/payment-link`, { method: 'DELETE' }), 'Payment link turned off')
const clearProblem = () => act(() => $fetch(`${base.value}/payment-link/problem`, { method: 'DELETE' }), 'Warning cleared')
const checkPayments = () => act(async () => {
  const r = await $fetch('/api/online-payments/sync', { method: 'POST' })
  toast.add({ title: r.recorded.length ? `Recorded ${r.recorded.length} online payment${r.recorded.length === 1 ? '' : 's'}` : 'No new online payments', color: 'success' })
})
async function copyLink() {
  if (!openLink.value) return
  await navigator.clipboard.writeText(openLink.value.url)
  toast.add({ title: 'Link copied', color: 'success' })
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string | null) => d ? day.format(new Date(`${d}T00:00:00Z`)) : ''
const methodLabel = (m: string) => PAYMENT_METHODS.find(x => x.value === m)?.label ?? m
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar :title="inv.number ? `Invoice ${inv.number}` : 'Draft invoice'" :parent="{ label: 'Invoices and Billing', to: '/billing' }">
        <template #trailing>
          <UBadge :color="state.color" variant="subtle" :label="state.label" />
        </template>
        <template #detail>
          <span class="text-default font-medium">{{ data!.clientName }}</span>
          <span>{{ data!.matterTitle }}</span>
        </template>
        <template #right>
          <template v-if="isDraft">
            <UButton v-if="!confirmDiscard" color="neutral" variant="ghost" label="Discard draft" @click="confirmDiscard = true" />
            <UButton v-else color="error" variant="soft" label="Yes, discard it" :loading="busy" @click="discard" />
            <UButton color="neutral" variant="ghost" icon="i-lucide-file-code" label="LEDES codes" @click="ledesOpen = true" />
            <UButton color="neutral" variant="outline" icon="i-lucide-file-text" label="Preview PDF" :to="`/api/invoices/${inv.id}/pdf`" target="_blank" external />
            <UButton icon="i-lucide-check" label="Issue invoice" :loading="busy" :disabled="!data!.lines.length" @click="issue" />
          </template>
          <template v-else>
            <UButton v-if="inv.status !== 'void' && inv.paidCents === 0" color="neutral" variant="ghost" label="Void" @click="voiding = true; voidReason = ''" />
            <UButton v-if="inv.status === 'issued' && balance > 0" color="neutral" variant="ghost" label="Write off" @click="openWriteOff" />
            <UButton color="neutral" variant="outline" icon="i-lucide-file-text" label="PDF" :to="`/api/invoices/${inv.id}/pdf`" target="_blank" external />
            <UButton v-if="inv.status !== 'void'" color="neutral" variant="outline" icon="i-lucide-file-code" label="LEDES" @click="ledesOpen = true" />
            <UDropdownMenu v-if="inv.status !== 'void'" :items="emailMenu">
              <UButton color="neutral" variant="outline" icon="i-lucide-mail" label="Email" trailing-icon="i-lucide-chevron-down" />
            </UDropdownMenu>
            <UButton v-if="inv.status === 'issued'" icon="i-lucide-banknote" label="Record payment" @click="openPay" />
          </template>
        </template>
      </AppNavbar>
    </template>

    <template #body>
      <div class="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div class="min-w-0 space-y-6">
          <UAlert
            v-if="unpaid.length && inv.status !== 'void'" color="warning" variant="subtle" icon="i-lucide-triangle-alert"
            :title="unpaid.length === 1 ? 'A cost on this invoice is from a vendor not paid yet' : `${unpaid.length} costs on this invoice are from vendors not paid yet`"
          >
            <template #description>
              <ul class="space-y-0.5 mt-1">
                <li v-for="c in unpaid" :key="c.lineId">
                  <button type="button" class="underline underline-offset-2 hover:text-highlighted" @click="openVendorBill(c.billId)">
                    {{ c.vendor }}{{ c.number ? ` No. ${c.number}` : '' }}
                  </button>: {{ c.description || 'cost' }}, {{ formatCents(c.amountCents) }}<template v-if="c.estimated && c.foreignAmount != null">, estimated from {{ formatForeign(c.foreignAmount, c.currency) }}</template><template v-if="c.markedPaidOn"> (marked paid, waiting for the bank)</template>
                </li>
              </ul>
              <p v-if="anyEstimated" class="mt-1.5">
                A cost in another currency is only an estimate until it is paid. Once it is on an issued invoice, paying it can no longer change it to what it actually cost. Pay it first, or take it off this invoice{{ isDraft ? ' and bill it next time' : '' }}.
              </p>
              <p v-else-if="isDraft" class="mt-1.5">
                Check the amounts match the vendors' invoices before issuing.
              </p>
            </template>
          </UAlert>
          <UAlert v-if="inv.status === 'void'" color="neutral" variant="subtle" icon="i-lucide-ban" title="This invoice was voided" :description="inv.voidReason ?? undefined" />

          <UCard :ui="{ body: 'p-0 sm:p-0' }">
            <template #header>
              <div class="flex items-center gap-2">
                <h2 class="font-semibold flex-1">
                  Lines
                </h2>
                <template v-if="isDraft">
                  <UButton color="neutral" variant="outline" size="xs" icon="i-lucide-plus" label="Add a fee" @click="openAdd('flat_fee')" />
                  <UButton color="neutral" variant="outline" size="xs" icon="i-lucide-minus" label="Add a credit" @click="openAdd('credit')" />
                </template>
              </div>
            </template>
            <table v-if="groups.length" class="w-full text-sm">
              <template v-for="g in groups" :key="g.key">
                <thead>
                  <tr class="bg-elevated/50 text-muted text-left">
                    <th class="hidden sm:table-cell px-4 py-2 font-medium w-28">
                      {{ g.title }}
                    </th>
                    <th class="py-2 pl-4 sm:pl-0 font-medium">
                      <span class="sm:hidden">{{ g.title }}</span>
                    </th>
                    <th class="hidden sm:table-cell px-4 py-2 font-medium text-right w-20">
                      {{ g.key === 'time' ? 'Hours' : '' }}
                    </th>
                    <th class="hidden sm:table-cell px-4 py-2 font-medium text-right w-24">
                      {{ g.key === 'time' ? 'Rate' : '' }}
                    </th>
                    <th class="px-4 py-2 font-medium text-right w-28">
                      Amount
                    </th>
                    <th v-if="isDraft" class="w-20" />
                  </tr>
                </thead>
                <tbody class="divide-y divide-default">
                  <tr v-for="l in g.lines" :key="l.id" class="align-top">
                    <td class="hidden sm:table-cell px-4 py-2 whitespace-nowrap text-muted">
                      {{ date(l.date) }}
                    </td>
                    <td class="py-2 pl-4 sm:pl-0">
                      <span class="whitespace-pre-line">{{ l.description || 'No description' }}</span>
                      <span class="block text-muted sm:hidden">{{ date(l.date) }}<template v-if="l.minutes"> · {{ formatHours(l.minutes) }} h</template><template v-if="l.kind === 'time' && l.rateCents != null"> at {{ formatCents(l.rateCents) }}</template></span>
                    </td>
                    <td class="hidden sm:table-cell px-4 py-2 text-right tabular-nums">
                      {{ l.minutes ? formatHours(l.minutes) : '' }}
                    </td>
                    <td class="hidden sm:table-cell px-4 py-2 text-right tabular-nums">
                      {{ l.kind === 'time' && l.rateCents != null ? formatCents(l.rateCents) : '' }}
                    </td>
                    <td class="px-4 py-2 text-right tabular-nums">
                      {{ formatCents(l.amountCents) }}
                    </td>
                    <td v-if="isDraft" class="px-2 py-1 text-right whitespace-nowrap">
                      <UButton icon="i-lucide-pencil" color="neutral" variant="ghost" size="xs" aria-label="Edit line" @click="editLine(l)" />
                      <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="xs" aria-label="Take off invoice" @click="removeLine(l)" />
                    </td>
                  </tr>
                </tbody>
              </template>
            </table>
            <p v-else class="px-4 py-6 text-muted text-sm">
              This invoice has no lines.
            </p>
            <template #footer>
              <dl class="ml-auto w-64 text-sm space-y-1">
                <div class="flex justify-between">
                  <dt class="text-muted">
                    Subtotal
                  </dt>
                  <dd class="tabular-nums">
                    {{ formatCents(inv.subtotalCents) }}
                  </dd>
                </div>
                <div v-if="inv.discountCents" class="flex justify-between">
                  <dt class="text-muted">
                    {{ inv.discountNote || 'Discount' }}
                  </dt>
                  <dd class="tabular-nums">
                    −{{ formatCents(inv.discountCents) }}
                  </dd>
                </div>
                <div class="flex justify-between font-semibold text-highlighted border-t border-default pt-1">
                  <dt>Total</dt>
                  <dd class="tabular-nums">
                    {{ formatCents(inv.totalCents + inv.creditedCents) }}
                  </dd>
                </div>
                <template v-if="!isDraft && inv.status !== 'void'">
                  <div v-if="inv.creditedCents" class="flex justify-between">
                    <dt class="text-muted">
                      Written off or credited
                    </dt>
                    <dd class="tabular-nums">
                      −{{ formatCents(inv.creditedCents) }}
                    </dd>
                  </div>
                  <div class="flex justify-between">
                    <dt class="text-muted">
                      Paid
                    </dt>
                    <dd class="tabular-nums">
                      {{ formatCents(inv.paidCents) }}
                    </dd>
                  </div>
                  <div class="flex justify-between font-semibold text-highlighted">
                    <dt>Balance due</dt>
                    <dd class="tabular-nums">
                      {{ formatCents(balance) }}
                    </dd>
                  </div>
                </template>
              </dl>
            </template>
          </UCard>

          <UCard v-if="!isDraft && inv.status !== 'void' && (data!.onlinePaymentsReady || link)">
            <template #header>
              <div class="flex items-center justify-between gap-3">
                <h2 class="font-semibold">
                  Pay online
                </h2>
                <UBadge v-if="openLink" color="success" variant="subtle" label="Link open" />
                <UBadge v-else-if="link?.status === 'paid'" color="neutral" variant="subtle" label="Paid online" />
              </div>
            </template>
            <div class="space-y-3 text-sm">
              <UAlert v-if="link?.problem" color="error" variant="subtle" icon="i-lucide-triangle-alert" title="Check an online payment" :description="link.problem" :actions="[{ label: 'I have dealt with it', color: 'neutral', variant: 'outline', onClick: clearProblem }]" />
              <template v-if="openLink">
                <div class="flex items-center gap-2">
                  <UInput :model-value="openLink.url" readonly class="flex-1 font-mono text-xs" />
                  <UButton icon="i-lucide-copy" color="neutral" variant="outline" aria-label="Copy link" @click="copyLink" />
                  <UButton icon="i-lucide-external-link" color="neutral" variant="outline" :to="openLink.url" target="_blank" aria-label="Open the payment page" />
                </div>
                <p class="text-muted">
                  Asks for {{ formatCents(openLink.amountCents) }}. It is in emails and on the PDF, and payments are recorded here by themselves<span v-if="openLink.checkedAt">, last checked {{ stamp.format(new Date(openLink.checkedAt)) }}</span>.
                </p>
                <UAlert v-if="linkStale" color="warning" variant="subtle" title="The balance went up since the link was made." :actions="[{ label: 'Update the link', onClick: makeLink }]" />
                <div class="flex flex-wrap gap-2">
                  <UButton color="neutral" variant="outline" icon="i-lucide-refresh-cw" label="Check for payments" :loading="busy" @click="checkPayments" />
                  <UButton color="neutral" variant="ghost" label="Turn off the link" :loading="busy" @click="removeLink" />
                </div>
              </template>
              <template v-else-if="canPayOnline && data!.onlinePaymentsReady">
                <p class="text-muted">
                  Let the client pay {{ formatCents(balance) }} by card or bank transfer. A link is also made by itself when you email this invoice.
                </p>
                <UButton color="neutral" variant="outline" icon="i-lucide-link" label="Make a payment link" :loading="busy" @click="makeLink" />
              </template>
              <p v-else-if="link?.status === 'paid'" class="text-muted">
                Paid through the payment link, which is now closed. Each online payment is listed under Payments and waits for its Confido deposit on the Bank tab.
              </p>
              <p v-else-if="link?.status === 'cancelled'" class="text-muted">
                The payment link was turned off.
              </p>
            </div>
          </UCard>

          <UCard v-if="!isDraft && inv.status !== 'void'" :ui="{ body: 'p-0 sm:p-0' }">
            <template #header>
              <h2 class="font-semibold">
                Payments
              </h2>
            </template>
            <ul v-if="data!.payments.length" class="divide-y divide-default text-sm">
              <li v-for="p in data!.payments" :key="p.id" class="flex items-center gap-3 px-4 py-2.5">
                <span class="w-28 text-muted">{{ date(p.receivedOn) }}</span>
                <span class="flex-1">{{ p.fromClio && p.notes ? p.notes : methodLabel(p.method) }}<span v-if="p.onlineTransactionId" class="text-muted"> · paid online</span><span v-else-if="p.reference" class="text-muted"> · {{ p.reference }}</span></span>
                <span class="tabular-nums font-medium">{{ formatCents(p.amountCents) }}</span>
                <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="xs" aria-label="Remove payment" @click="removePayment(p.id)" />
              </li>
            </ul>
            <p v-else-if="!data!.credits.length" class="px-4 py-6 text-muted text-sm">
              No payments recorded yet.
            </p>
            <ul v-if="data!.credits.length" class="divide-y divide-default border-t border-default text-sm">
              <li v-for="c in data!.credits" :key="c.id" class="flex items-center gap-3 px-4 py-2.5">
                <span class="w-28 text-muted">{{ date(c.creditedOn) }}</span>
                <span class="flex-1">{{ c.clioId ? 'Credit in Clio' : 'Written off' }}<span v-if="c.reason" class="text-muted"> · {{ c.reason }}</span></span>
                <span class="tabular-nums font-medium">−{{ formatCents(c.amountCents) }}</span>
                <UButton v-if="!c.clioId" icon="i-lucide-x" color="neutral" variant="ghost" size="xs" aria-label="Remove write-off" @click="removeWriteOff(c.id)" />
                <span v-else class="w-6" />
              </li>
            </ul>
          </UCard>

          <UCard v-if="!isDraft" :ui="{ body: 'p-0 sm:p-0' }">
            <template #header>
              <h2 class="font-semibold">
                Emails
              </h2>
            </template>
            <ul v-if="data!.emails.length" class="divide-y divide-default text-sm">
              <li v-for="e in data!.emails" :key="e.id">
                <button type="button" class="w-full text-left flex items-center gap-3 px-4 py-2.5 hover:bg-elevated/50" @click="reading = e">
                  <span class="w-24 sm:w-40 shrink-0 text-muted">{{ stamp.format(new Date(e.at)) }}</span>
                  <span class="flex-1 min-w-0">
                    <span class="block truncate">{{ KIND_LABEL[e.kind] ?? e.kind }}<span v-if="e.templateName" class="text-muted"> · {{ e.templateName }}</span></span>
                    <span class="block text-xs text-muted truncate">{{ e.status === 'failed' ? e.error : `To ${e.toAddresses}` }}</span>
                  </span>
                  <UBadge :color="e.status === 'sent' ? 'success' : 'error'" variant="subtle" :label="e.status === 'sent' ? 'Sent' : 'Failed'" />
                </button>
              </li>
            </ul>
            <p v-else class="px-4 py-6 text-muted text-sm">
              Nothing has been emailed for this invoice yet.
            </p>
          </UCard>
        </div>

        <div class="space-y-6">
          <UCard>
            <div class="mb-4 border-b border-default pb-4">
              <p class="text-sm text-muted">
                {{ inv.status === 'issued' ? 'Balance due' : isDraft ? 'Draft total' : 'Total' }}
              </p>
              <DashboardFigure :value="formatCents(inv.status === 'issued' ? balance : inv.totalCents)">
                <template v-if="inv.status === 'issued' && balance !== inv.totalCents">
                  of {{ formatCents(inv.totalCents) }}
                </template>
              </DashboardFigure>
            </div>
            <dl class="space-y-3 text-sm">
              <div>
                <dt class="text-muted">
                  Bill to
                </dt>
                <dd>
                  <ULink :to="`/contacts/${inv.clientId}`" class="text-primary font-medium">
                    {{ data!.clientName }}
                  </ULink>
                  <div v-if="data!.clientAddress" class="whitespace-pre-line text-muted">
                    {{ data!.clientAddress }}
                  </div>
                </dd>
              </div>
              <div>
                <dt class="text-muted">
                  Matter
                </dt>
                <dd>
                  <ULink :to="`/matters/${inv.matterId}`" class="text-primary">
                    {{ data!.matterTitle }}
                  </ULink>
                  <div class="text-muted tabular-nums">
                    {{ data!.matterNumber }}
                  </div>
                </dd>
              </div>
              <template v-if="!isDraft">
                <div>
                  <dt class="text-muted">
                    Invoice date
                  </dt>
                  <dd>{{ date(inv.issuedOn) }}</dd>
                </div>
                <div>
                  <dt class="text-muted">
                    Due
                  </dt>
                  <dd>{{ date(inv.dueOn) }}</dd>
                </div>
                <div v-if="inv.notes">
                  <dt class="text-muted">
                    Note to client
                  </dt>
                  <dd class="whitespace-pre-line">
                    {{ inv.notes }}
                  </dd>
                </div>
              </template>
            </dl>
          </UCard>

          <UCard v-if="isDraft">
            <template #header>
              <h2 class="font-semibold">
                Dates and discount
              </h2>
            </template>
            <form class="space-y-3" @submit.prevent="saveDetails">
              <div class="grid sm:grid-cols-2 lg:grid-cols-1 gap-3">
                <UFormField label="Invoice date" hint="Today if blank">
                  <UInput v-model="details.issuedOn" type="date" class="w-full" />
                </UFormField>
                <UFormField label="Due" :hint="`${terms?.settings.termsDays ?? 30} days if blank`">
                  <UInput v-model="details.dueOn" type="date" class="w-full" />
                </UFormField>
              </div>
              <div class="grid grid-cols-2 gap-3">
                <UFormField label="Discount">
                  <UInput v-model="details.discount" placeholder="0.00" inputmode="decimal" class="w-full" />
                </UFormField>
                <UFormField label="Shown as">
                  <UInput v-model="details.discountNote" placeholder="Discount" class="w-full" />
                </UFormField>
              </div>
              <UFormField label="Note to client">
                <UTextarea v-model="details.notes" :rows="3" autoresize class="w-full" />
              </UFormField>
              <UButton type="submit" color="neutral" variant="outline" label="Save details" :loading="busy" />
            </form>
          </UCard>
        </div>
      </div>

      <UModal :open="!!editing" title="Edit line" :description="editing?.kind === 'time' || editing?.kind === 'expense' ? 'This also changes the entry behind it.' : undefined" @update:open="v => { if (!v) editing = null }">
        <template #body>
          <form class="space-y-4" @submit.prevent="saveLine">
            <UFormField label="Description">
              <UTextarea v-model="lineForm.description" :rows="3" autoresize class="w-full" />
            </UFormField>
            <div v-if="editing?.kind === 'time'" class="grid grid-cols-2 gap-3">
              <UFormField label="Hours">
                <UInput v-model="lineForm.hours" class="w-full" />
              </UFormField>
              <UFormField label="Rate per hour">
                <UInput v-model="lineForm.rate" inputmode="decimal" class="w-full" />
              </UFormField>
            </div>
            <UFormField v-else label="Amount">
              <UInput v-model="lineForm.amount" inputmode="decimal" class="w-full" />
            </UFormField>
            <div class="flex justify-end gap-2">
              <UButton color="neutral" variant="ghost" label="Cancel" @click="editing = null" />
              <UButton type="submit" label="Save line" :loading="busy" />
            </div>
          </form>
        </template>
      </UModal>

      <UModal :open="!!adding" :title="adding === 'credit' ? 'Add a credit' : 'Add a fee'" :description="adding === 'credit' ? 'Reduces this invoice, for example a courtesy credit.' : 'A fixed fee that is not tied to recorded time.'" @update:open="v => { if (!v) adding = null }">
        <template #body>
          <form class="space-y-4" @submit.prevent="saveAdd">
            <UFormField label="Description">
              <UInput v-model="addForm.description" class="w-full" autofocus />
            </UFormField>
            <UFormField label="Amount">
              <UInput v-model="addForm.amount" inputmode="decimal" placeholder="0.00" class="w-full" />
            </UFormField>
            <div class="flex justify-end gap-2">
              <UButton color="neutral" variant="ghost" label="Cancel" @click="adding = null" />
              <UButton type="submit" :label="adding === 'credit' ? 'Add credit' : 'Add fee'" :loading="busy" :disabled="!addForm.description.trim()" />
            </div>
          </form>
        </template>
      </UModal>

      <UModal v-model:open="paying" title="Record payment" :description="`Balance due ${formatCents(balance)}`">
        <template #body>
          <form class="space-y-4" @submit.prevent="savePay">
            <UAlert
              v-if="trustCents"
              color="info"
              variant="subtle"
              icon="i-lucide-shield"
              :title="`This matter holds ${formatCents(trustCents)} in trust.`"
              :actions="payForm.method === 'trust' ? [] : [{ label: 'Pay from trust', color: 'neutral', variant: 'outline', onClick: payFromTrust }]"
            />
            <p v-if="payForm.method === 'trust'" class="text-sm text-muted">
              {{ trustCents ? 'The amount moves from the matter\'s trust money to the operating account.' : 'This matter holds no money in trust.' }}
            </p>
            <div class="grid grid-cols-2 gap-3">
              <UFormField label="Received on">
                <UInput v-model="payForm.receivedOn" type="date" class="w-full" />
              </UFormField>
              <UFormField label="Amount">
                <UInput v-model="payForm.amount" inputmode="decimal" class="w-full" />
              </UFormField>
            </div>
            <div class="grid grid-cols-2 gap-3">
              <UFormField label="How it was paid">
                <USelect v-model="payForm.method" :items="[...PAYMENT_METHODS]" class="w-full" />
              </UFormField>
              <UFormField label="Reference" hint="Check number, etc.">
                <UInput v-model="payForm.reference" class="w-full" />
              </UFormField>
            </div>
            <div class="flex justify-end gap-2">
              <UButton color="neutral" variant="ghost" label="Cancel" @click="paying = false" />
              <UButton type="submit" label="Record payment" :loading="busy" />
            </div>
          </form>
        </template>
      </UModal>

      <LedesModal v-model:open="ledesOpen" :invoice-id="inv.id" @saved="refresh()" />
      <SendEmailModal v-if="!isDraft" v-model:open="emailing" :invoice-id="inv.id" :kind="emailKind" @sent="refresh()" />

      <UModal :open="!!reading" :title="reading?.subject" :description="reading ? `${reading.status === 'sent' ? 'Sent' : 'Not sent'} ${stamp.format(new Date(reading.at))} to ${reading.toAddresses}${reading.ccAddresses ? `, cc ${reading.ccAddresses}` : ''}` : undefined" @update:open="v => { if (!v) reading = null }">
        <template #body>
          <UAlert v-if="reading?.error" color="error" variant="subtle" :title="reading.error" class="mb-3" />
          <p class="whitespace-pre-line text-sm">
            {{ reading?.body }}
          </p>
          <p v-if="reading?.attachment" class="mt-4 flex items-center gap-1.5 text-sm text-muted">
            <UIcon name="i-lucide-paperclip" class="size-4" /> {{ reading.attachment }}
          </p>
        </template>
      </UModal>

      <UModal v-model:open="writingOff" title="Write off" description="Takes this amount off what the client owes, without money coming in. Nothing is entered in the books. Writing off the whole balance settles the invoice.">
        <template #body>
          <form class="space-y-4" @submit.prevent="doWriteOff">
            <UFormField label="Amount" :hint="`Balance due ${formatCents(balance)}`">
              <UInput v-model="writeOff.amount" inputmode="decimal" class="w-full" autofocus />
            </UFormField>
            <UFormField label="Reason" hint="Kept with the invoice; the client does not see it">
              <UInput v-model="writeOff.reason" class="w-full" placeholder="Courtesy reduction" />
            </UFormField>
            <div class="flex justify-end gap-2">
              <UButton color="neutral" variant="ghost" label="Cancel" @click="writingOff = false" />
              <UButton type="submit" label="Write off" :loading="busy" :disabled="!writeOff.reason.trim()" />
            </div>
          </form>
        </template>
      </UModal>

      <UModal v-model:open="voiding" title="Void this invoice" description="The number stays used. Its time and expenses go back to unbilled so they can be billed again.">
        <template #body>
          <form class="space-y-4" @submit.prevent="doVoid">
            <UFormField label="Reason">
              <UInput v-model="voidReason" class="w-full" autofocus />
            </UFormField>
            <div class="flex justify-end gap-2">
              <UButton color="neutral" variant="ghost" label="Cancel" @click="voiding = false" />
              <UButton type="submit" color="error" label="Void invoice" :loading="busy" :disabled="!voidReason.trim()" />
            </div>
          </form>
        </template>
      </UModal>
      <UModal v-model:open="confirmIssue" title="Issue with costs not paid yet?" :description="`${unpaid.length === 1 ? 'One cost' : `${unpaid.length} costs`} on this invoice ${unpaid.length === 1 ? 'is' : 'are'} owed to a vendor that has not been paid.`">
        <template #body>
          <ul class="text-sm space-y-1">
            <li v-for="c in unpaid" :key="c.lineId" class="flex gap-3">
              <span class="flex-1 min-w-0 truncate">{{ c.vendor }}{{ c.number ? ` No. ${c.number}` : '' }} · {{ c.description || 'cost' }}</span>
              <span class="tabular-nums whitespace-nowrap">{{ c.estimated && c.foreignAmount != null ? `${formatForeign(c.foreignAmount, c.currency)}, about ` : '' }}{{ formatCents(c.amountCents) }}</span>
            </li>
          </ul>
          <p class="text-sm text-muted mt-3">
            <template v-if="anyEstimated">
              The dollars for a cost in another currency are an estimate. After issuing, paying it will not change the client's cost to what it actually came to.
            </template>
            <template v-else>
              Check each amount matches the vendor's invoice.
            </template>
          </p>
        </template>
        <template #footer>
          <div class="flex justify-end gap-2 w-full">
            <UButton color="neutral" variant="ghost" label="Go back and check" @click="confirmIssue = false" />
            <UButton icon="i-lucide-check" label="Issue anyway" :loading="busy" @click="issueAnyway" />
          </div>
        </template>
      </UModal>
      <ExpenseModal v-model:open="vendorBillOpen" :bill-id="vendorBill" @done="refresh()" />
    </template>
  </UDashboardPanel>
</template>
