<script setup lang="ts">
import { formatCents } from '#shared/practice'
import type { BankLine } from '~/components/BankLinePanel.vue'
import { useLocalStorage } from '@vueuse/core'
import { bankDisplayName, bankGroupKey, guessPaymentMethod } from '#shared/bank'
import { estimated } from '#shared/bills'
import { formatForeign } from '#shared/currency'
import type { BankRuleDraft } from '~/components/BankRuleModal.vue'

/**
 * The bank and card: bring in transactions, then work down the list. Lines the
 * app recognises can be accepted in one go; the rest are opened in the panel
 * beside the list, entered, and the next one comes up.
 */
const emit = defineEmits<{ changed: [] }>()
const toast = useToast()

const { data: setup, refresh: refreshSetup } = await useFetch('/api/bank')
const accountId = ref<string | undefined>(setup.value?.accounts[0]?.id)
const account = computed(() => setup.value?.accounts.find(a => a.id === accountId.value) ?? null)
const isTrust = computed(() => account.value?.kind === 'trust')
const view = ref<'new' | 'done' | 'ignored'>('new')
const { data: lines, refresh: refreshLines, status, error: linesError } = await useFetch<BankLine[]>('/api/bank/transactions', {
  query: computed(() => ({ bankAccountId: accountId.value, status: view.value })),
  immediate: !!accountId.value,
  default: () => []
})
async function reload() {
  await Promise.all([refreshSetup(), refreshLines()])
  emit('changed')
}

// Trust accounts change only through Trust, and a bank account cannot be its own category.
const choices = computed(() => (setup.value?.ledger ?? [])
  .filter(a => !a.archived && a.systemKey !== 'trust_bank' && a.systemKey !== 'client_trust_funds' && a.id !== account.value?.ledgerAccountId)
  .map(a => ({ id: a.id, label: `${a.code} ${a.name}` })))
const accountLabel = (id: string | null | undefined) => choices.value.find(c => c.id === id)?.label

/** The account chosen on each row; starts as what a rule suggests. */
const chosen = reactive<Record<string, string | undefined>>({})
watch(lines, (rows) => {
  for (const r of rows ?? []) if (!chosen[r.id]) chosen[r.id] = r.suggestedAccountId ?? undefined
}, { immediate: true })

// What the app makes of a line, in the order it is surest.
type Kind = 'match' | 'invoice' | 'bill' | 'cost' | 'rule' | 'none'
const exact = (l: BankLine) => l.candidates.find(c => c.exact)
function kindOf(l: BankLine): Kind {
  if (exact(l)) return 'match'
  if (l.invoices.length) return 'invoice'
  if (l.bills.length || l.billSet?.length) return 'bill'
  if (l.costs?.length) return 'cost'
  if (!isTrust.value && l.suggestedAccountId) return 'rule'
  return 'none'
}
const KIND: Record<Exclude<Kind, 'none'>, { label: string, action: string }> = {
  match: { label: 'Already in the books', action: 'Match' },
  invoice: { label: 'Pays an invoice', action: 'Record payment' },
  bill: { label: 'Pays an expense', action: 'Record payment' },
  cost: { label: 'Pays an expense', action: 'Record payment' },
  rule: { label: 'Remembered choice', action: 'Enter' }
}
function hintText(l: BankLine) {
  const k = kindOf(l)
  if (k === 'match') return `${exact(l)!.memo}${exact(l)!.feeCents ? ` · less a ${formatCents(exact(l)!.feeCents!)} Wise fee` : ''}`
  if (k === 'invoice') return `Invoice ${l.invoices[0]!.number ?? ''} · ${l.invoices[0]!.client}${l.invoices.length > 1 ? ` (and ${l.invoices.length - 1} more for this amount)` : ''}`
  if (k === 'bill' && !l.bills.length) return `${setVendors(l.billSet!)} · ${l.billSet!.length} expenses together (${l.billSet!.map(b => b.number ? `No. ${b.number}` : null).filter(Boolean).join(', ') || 'no numbers'})`
  if (k === 'bill') return `${l.bills[0]!.vendor}${l.bills[0]!.number ? ` · No. ${l.bills[0]!.number}` : ''}${estimated(l.bills[0]!) && l.bills[0]!.foreignTotal ? ` · ${formatForeign(l.bills[0]!.foreignTotal, l.bills[0]!.currency!)}, estimated ${formatCents(l.bills[0]!.balanceCents)}` : ''}${l.bills.length > 1 ? ` (and ${l.bills.length - 1} more for this amount)` : ''}`
  if (k === 'cost') return `${l.costs![0]!.matter}${l.costs![0]!.description ? ` · ${l.costs![0]!.description}` : ''}${l.costs!.length > 1 ? ` (and ${l.costs!.length - 1} more for this amount)` : ''}`
  if (k === 'rule') return `${accountLabel(l.suggestedAccountId) ?? ''}${l.topUp ? ` · ${formatCents(l.topUp.arrivedCents)}, plus a ${formatCents(l.topUp.feeCents)} Wise fee` : ''}`
  return ''
}
const setVendors = (bs: { vendor: string }[]) => { const v = [...new Set(bs.map(b => b.vendor))]; return v.length === 1 ? v[0]! : `${v.length} vendors` }
/** One click is enough when there is a single thing the line can be. */
const oneClick = (l: BankLine) => {
  const k = kindOf(l)
  return k === 'match' || k === 'rule' || (k === 'invoice' && l.invoices.length === 1) || (k === 'bill' && ((l.bills.length === 1 && (l.bills[0]!.balanceCents === -l.amountCents || !!l.bills[0]!.markedPaidOn)) || (!l.bills.length && !!l.billSet?.length && l.billSet.every(b => !!b.markedPaidOn))))
}
const startFor = (l: BankLine) => ({ match: 'match', invoice: 'invoice', bill: 'bill', cost: 'bill', rule: 'split', none: isTrust.value ? 'match' : 'split' } as const)[kindOf(l)]

// Filters over the list.
const direction = ref<'all' | 'in' | 'out'>('all')
const q = ref('')
const shown = computed(() => {
  const s = q.value.trim().toLowerCase()
  return (lines.value ?? []).filter(l =>
    (direction.value === 'all' || (direction.value === 'in') === (l.amountCents > 0))
    && (!s || `${l.description} ${bankDisplayName(l.description)} ${(Math.abs(l.amountCents) / 100).toFixed(2)} ${l.checkNumber ?? ''} ${hintText(l)} ${l.postedTo.join(' ')}`.toLowerCase().includes(s)))
})
const ready = computed(() => view.value === 'new' ? shown.value.filter(l => kindOf(l) !== 'none') : [])
const undecided = computed(() => view.value === 'new' ? shown.value.filter(l => kindOf(l) === 'none') : [])
const acceptable = computed(() => ready.value.filter(oneClick))
/** The list in the order it is drawn, which is the order the keyboard and "next" follow. */
const ordered = computed(() => view.value === 'new' ? [...ready.value, ...undecided.value] : shown.value)
const sections = computed(() => view.value === 'new'
  ? [
      { key: 'ready', title: 'Ready to accept', note: 'the app already recognises these', rows: ready.value },
      { key: 'undecided', title: isTrust.value ? 'No trust entry found yet' : 'Needs your decision', note: isTrust.value ? 'record these on the matter in Trust, then match them here' : 'open a line, or tick several to enter them together', rows: undecided.value }
    ].filter(s => s.rows.length)
  : [{ key: 'all', title: '', note: '', rows: shown.value }])

// The line open in the panel.
const selectedId = ref<string | null>(null)
const selected = computed(() => view.value === 'new' ? ordered.value.find(l => l.id === selectedId.value) ?? null : null)
const start = ref<'split' | 'match' | 'invoice' | 'bill'>('split')
function select(l: BankLine | null, at?: 'split' | 'match' | 'invoice' | 'bill') {
  selectedId.value = l?.id ?? null
  if (l) start.value = at ?? startFor(l)
}
function step(by: 1 | -1) {
  const rows = ordered.value
  if (!rows.length) return
  const i = rows.findIndex(l => l.id === selectedId.value)
  select(rows[Math.max(0, Math.min(rows.length - 1, i < 0 ? 0 : i + by))] ?? null)
}
/** The line to open once these are dealt with: the next one down, else the one above. */
function after(ids: string[]) {
  const rows = ordered.value
  const i = rows.findIndex(l => l.id === selectedId.value)
  if (i < 0) return null
  return rows.slice(i + 1).find(l => !ids.includes(l.id))?.id ?? rows.slice(0, i).reverse().find(l => !ids.includes(l.id))?.id ?? null
}
const similar = computed(() => {
  const l = selected.value
  if (!l || isTrust.value) return []
  const key = bankGroupKey(l)
  return undecided.value.filter(o => o.id !== l.id && bankGroupKey(o) === key)
})
watch([accountId, view], () => {
  selectedId.value = null
  ticked.value = []
  recent.value = []
})

// Lines finished in this sitting stay in view, so a slip can be undone at once.
const recent = ref<{ id: string, name: string, amountCents: number, what: string }[]>([])
function remember(ids: string[], what: string) {
  const rows = (lines.value ?? []).filter(l => ids.includes(l.id)).map(l => ({ id: l.id, name: bankDisplayName(l.description), amountCents: l.amountCents, what }))
  recent.value = [...rows, ...recent.value.filter(r => !ids.includes(r.id))].slice(0, 6)
}

const busy = ref<string | null>(null)
const send = (id: string, path: string, body: Record<string, unknown>) => $fetch(`/api/bank/transactions/${id}/${path}`, { method: 'POST', body })
const failed = (e: any) => toast.add({ title: e?.data?.statusMessage || 'Could not do that', color: 'error' })
/** What accepting a recognised line does, and what to call it afterwards. */
function quick(l: BankLine): [path: string, body: Record<string, unknown>, done: string] {
  const k = kindOf(l)
  if (k === 'match') return ['match', { lineIds: exact(l)!.together ?? [exact(l)!.lineId] }, 'Matched']
  if (k === 'invoice') return ['invoice-payment', { invoices: [{ invoiceId: l.invoices[0]!.id, amountCents: l.amountCents }], method: guessPaymentMethod(l.description, l.bankType) }, `Payment on invoice ${l.invoices[0]!.number ?? ''}`.trim()]
  if (k === 'bill' && !l.bills.length) return ['bill-payment', { bills: l.billSet!.map(b => ({ billId: b.id, amountCents: b.balanceCents })) }, `Paid ${l.billSet!.length} expenses from ${setVendors(l.billSet!)}`]
  if (k === 'bill') return ['bill-payment', { bills: [{ billId: l.bills[0]!.id, amountCents: -l.amountCents, settle: estimated(l.bills[0]!) }] }, `Paid the expense from ${l.bills[0]!.vendor}`]
  return ['categorize', { splits: [{ accountId: chosen[l.id], amountCents: Math.abs(l.amountCents) }] }, `Entered to ${accountLabel(chosen[l.id]) ?? 'the books'}`]
}
async function finish(ids: string[], what: string, message: string) {
  const next = after(ids)
  remember(ids, what)
  ticked.value = ticked.value.filter(id => !ids.includes(id))
  toast.add({ title: message, color: 'success' })
  await reload()
  if (selectedId.value && ids.includes(selectedId.value)) select(ordered.value.find(l => l.id === next) ?? null)
}
async function accept(l: BankLine) {
  if (!oneClick(l)) return select(l)
  busy.value = l.id
  try {
    const [path, body, what] = quick(l)
    await send(l.id, path, body)
    await finish([l.id], what, what)
  }
  catch (e) {
    failed(e)
  }
  finally {
    busy.value = null
  }
}
async function enter(l: BankLine) {
  if (!chosen[l.id]) return select(l)
  busy.value = l.id
  try {
    const [path, body, what] = quick(l)
    await send(l.id, path, body)
    await finish([l.id], what, what)
  }
  catch (e) {
    failed(e)
  }
  finally {
    busy.value = null
  }
}
/** Runs the same kind of step over several lines, and says plainly if any did not go through. */
async function each(rows: BankLine[], key: string, work: (l: BankLine) => Promise<string>, noun: string) {
  busy.value = key
  const done: string[] = []
  let what = ''
  for (const l of rows) {
    try {
      what = await work(l)
      done.push(l.id)
    }
    catch { /* counted below */ }
  }
  busy.value = null
  if (done.length) await finish(done, rows.length === 1 ? what : noun, `${done.length} ${noun.toLowerCase()}`)
  if (done.length < rows.length) toast.add({ title: `${rows.length - done.length} could not be done and ${rows.length - done.length === 1 ? 'is' : 'are'} still in the list`, color: 'warning' })
}
const acceptAll = () => each(acceptable.value, 'all', async (l) => {
  const [path, body, what] = quick(l)
  await send(l.id, path, body)
  return what
}, 'Accepted')

// Several undecided lines entered to one account together.
const ticked = ref<string[]>([])
const bulkAccount = ref<string | undefined>()
const tick = (id: string) => ticked.value = ticked.value.includes(id) ? ticked.value.filter(x => x !== id) : [...ticked.value, id]
const tickedRows = computed(() => undecided.value.filter(l => ticked.value.includes(l.id)))
const enterTicked = () => each(tickedRows.value, 'bulk', async (l) => {
  await send(l.id, 'categorize', { splits: [{ accountId: bulkAccount.value, amountCents: Math.abs(l.amountCents) }] })
  return `Entered to ${accountLabel(bulkAccount.value) ?? 'the books'}`
}, 'Entered in the books')
const leaveOutTicked = () => each(tickedRows.value, 'bulk', async (l) => {
  await send(l.id, 'ignore', { note: null })
  return 'Left out'
}, 'Left out')

async function undo(id: string) {
  busy.value = id
  try {
    await send(id, 'undo', {})
    recent.value = recent.value.filter(r => r.id !== id)
    toast.add({ title: 'Back in the review list', color: 'success' })
    await reload()
  }
  catch (e) {
    failed(e)
  }
  finally {
    busy.value = null
  }
}

// From the panel.
const panel = useTemplateRef<{ submit: () => void, leaveOut: () => void }>('panel')
const panelDone = (message: string, ids: string[]) => finish(ids, ids.length > 1 ? 'Entered in the books' : message, message)

// Arrow keys move through the list, Enter does the panel's main action, X leaves the line out.
function onKey(e: KeyboardEvent) {
  if (e.metaKey || e.ctrlKey || e.altKey || view.value !== 'new' || busy.value) return
  const t = e.target as HTMLElement | null
  if (t && t.closest('input, textarea, select, button, a, [role=combobox], [role=listbox], [role=option], [role=dialog], [contenteditable=true]')) return
  if (e.key === 'ArrowDown' || e.key === 'j') step(1)
  else if (e.key === 'ArrowUp' || e.key === 'k') step(-1)
  else if (e.key === 'Enter' && selected.value) panel.value?.submit()
  else if ((e.key === 'x' || e.key === 'X') && selected.value) panel.value?.leaveOut()
  else if (e.key === 'Escape' && selected.value) select(null)
  else return
  e.preventDefault()
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
watch(selectedId, id => id && nextTick(() => document.getElementById(`bank-line-${id}`)?.scrollIntoView({ block: 'nearest' })))

// A rule started from the panel, with the line's text, direction and account filled in.
const ruleDraft = ref<Partial<BankRuleDraft> | null>(null)
const ruleOpen = ref(false)
function openRule(draft: Partial<BankRuleDraft>) {
  ruleDraft.value = { ...draft, bankAccountId: account.value?.id ?? null }
  ruleOpen.value = true
}

// The panel beside the list: dragged wider or narrower by its left edge, and remembered.
const PANEL_DEFAULT = 448
const panelWidth = useLocalStorage('jlpm-bank-panel-width', PANEL_DEFAULT)
const columns = ref<HTMLElement | null>(null)
const resizing = ref(false)
function startResize(e: PointerEvent) {
  const startX = e.clientX
  const startW = panelWidth.value
  const max = Math.max(420, Math.min(1100, (columns.value?.clientWidth ?? 1400) - 420))
  resizing.value = true
  const move = (ev: PointerEvent) => { panelWidth.value = Math.round(Math.min(max, Math.max(360, startW + startX - ev.clientX))) }
  const up = () => {
    resizing.value = false
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  e.preventDefault()
}
function resizeKey(e: KeyboardEvent) {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  e.preventDefault()
  e.stopPropagation()
  panelWidth.value = Math.min(1100, Math.max(360, panelWidth.value + (e.key === 'ArrowLeft' ? 32 : -32)))
}

const importOpen = ref(false)
async function imported(added: number) {
  view.value = 'new'
  toast.add({ title: `${added} transaction${added === 1 ? '' : 's'} brought in`, color: 'success' })
  await reload()
}
const reconcileOpen = ref(false)
function reconciled() {
  toast.add({ title: 'Reconciliation recorded', color: 'success' })
}

const payeeName = (id: string | null) => id ? setup.value?.payees.find(p => p.id === id)?.label : undefined
const thisYear = new Date().getFullYear()
const short = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
const long = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string) => (Number(d.slice(0, 4)) === thisYear ? short : long).format(new Date(`${d}T00:00:00Z`))
const money = (c: number) => `${c > 0 ? '+' : '−'}${formatCents(Math.abs(c))}`
const total = computed(() => account.value ? account.value.toReview + account.value.done + account.value.ignored : 0)

// The bank feed (Plaid), where this account has one: the bank's own balance and lines still pending there.
const feed = computed(() => (account.value && setup.value?.feed?.[account.value.id]) || null)
const feedFor = (id: string) => setup.value?.feed?.[id] ?? null
const anyFeed = computed(() => Object.keys(setup.value?.feed ?? {}).length > 0)
const pendingOpen = ref(false)
const syncing = ref(false)
async function syncFeed() {
  syncing.value = true
  try {
    const r = await $fetch('/api/bank/feed/sync', { method: 'POST' })
    toast.add({
      title: r.added ? `Brought in ${r.added} new line${r.added === 1 ? '' : 's'} from the bank` : 'Nothing new from the bank',
      description: r.problems.length ? r.problems.join(' ') : undefined,
      color: r.problems.length ? 'warning' : 'success'
    })
    await reload()
  }
  catch (e: any) {
    toast.add({ title: e?.data?.statusMessage || 'Plaid did not answer', color: 'error' })
  }
  finally {
    syncing.value = false
  }
}
const ago = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
function since(at: string | null) {
  if (!at) return 'not yet checked'
  const mins = Math.round((Date.now() - new Date(at).getTime()) / 60_000)
  return mins < 60 ? `checked ${ago.format(-mins, 'minute')}` : mins < 48 * 60 ? `checked ${ago.format(-Math.round(mins / 60), 'hour')}` : `checked ${ago.format(-Math.round(mins / 1440), 'day')}`
}
const reviewed = computed(() => account.value ? account.value.done + account.value.ignored : 0)
const VIEWS = computed(() => [
  { label: `To review · ${account.value?.toReview ?? 0}`, value: 'new' },
  { label: `Done · ${account.value?.done ?? 0}`, value: 'done' },
  { label: `Left out · ${account.value?.ignored ?? 0}`, value: 'ignored' }
])
const DIRECTIONS = [{ label: 'All', value: 'all' }, { label: 'Money in', value: 'in' }, { label: 'Money out', value: 'out' }]
// With the panel open the list keeps to date, name, amount and a tag; the detail is in the panel.
/** The bank's own wording is shown only when it says more than the tidied name. */
const sameName = (l: BankLine) => l.description.trim().toLowerCase() === bankDisplayName(l.description).toLowerCase()
const cols = computed(() => selected.value
  ? 'grid-cols-[5.5rem_minmax(0,1fr)_7rem_minmax(0,10rem)]'
  : view.value === 'new'
    ? 'grid-cols-[1.25rem_5.5rem_minmax(11rem,1.3fr)_7rem_minmax(12rem,1.2fr)_11rem] min-w-[48rem]'
    : 'grid-cols-[5.5rem_minmax(14rem,1.2fr)_7.5rem_minmax(18rem,1.4fr)_6rem] min-w-[56rem]')
</script>

<template>
  <div class="space-y-4">
    <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
      <button
        v-for="a in setup?.accounts ?? []"
        :key="a.id"
        type="button"
        class="flex flex-col justify-start rounded-lg border px-4 py-3 text-left bg-default"
        :class="a.id === accountId ? 'border-inverted ring-1 ring-inverted' : 'border-default hover:bg-elevated/50'"
        :aria-pressed="a.id === accountId"
        @click="accountId = a.id"
      >
        <div class="flex items-center gap-2">
          <UIcon :name="a.kind === 'credit_card' ? 'i-lucide-credit-card' : a.kind === 'trust' ? 'i-lucide-shield' : 'i-lucide-landmark'" class="text-muted" />
          <span class="font-medium flex-1 truncate">{{ a.name }}</span>
          <span v-if="a.toReview" class="text-sm font-medium text-default">{{ a.toReview }} to review</span>
          <span v-else-if="a.latest" class="flex items-center gap-1 text-sm text-muted"><UIcon name="i-lucide-check" class="text-success" /> All reviewed</span>
        </div>
        <div class="mt-1 font-semibold text-highlighted" :class="a.id === accountId ? 'text-2xl' : 'text-lg leading-8'">
          {{ formatCents(a.booksCents) }}
        </div>
        <div class="text-sm text-muted">
          {{ a.kind === 'credit_card' ? 'Owed by the books' : a.kind === 'trust' ? 'Held for clients, by the books' : 'Balance by the books' }}<span v-if="a.latest"> · bank activity through {{ date(a.latest) }}</span>
        </div>
        <div v-if="feedFor(a.id)" class="mt-1 flex items-start gap-1.5 text-sm" :class="feedFor(a.id)!.status === 'ok' ? 'text-muted' : 'text-error'">
          <UIcon name="i-lucide-radio-tower" class="mt-0.5 size-4 shrink-0" />
          <span v-if="feedFor(a.id)!.status === 'login_required'">Bank feed needs you to sign in again</span>
          <span v-else-if="feedFor(a.id)!.status === 'wrong_mode'">Bank feed needs connecting again (Settings, Integrations)</span>
          <span v-else>
            <template v-if="feedFor(a.id)!.currentCents != null">{{ feedFor(a.id)!.institution === 'Wise' ? 'Wise says' : 'Bank says' }} {{ formatCents(feedFor(a.id)!.currentCents!) }}<template v-if="feedFor(a.id)!.currentCents !== a.booksCents"> ({{ formatCents(Math.abs(feedFor(a.id)!.currentCents! - a.booksCents)) }} apart)</template> · </template>{{ since(feedFor(a.id)!.lastSyncedAt) }}
          </span>
        </div>
      </button>
    </div>

    <div v-if="account" class="flex flex-wrap items-center gap-x-3 gap-y-2 pt-2">
      <div class="mr-auto flex items-baseline gap-3">
        <h2 class="font-semibold text-highlighted">
          {{ account.name }}
        </h2>
        <span v-if="total" class="text-sm text-muted">{{ reviewed }} of {{ total }} reviewed</span>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <UButton v-if="!isTrust" color="neutral" variant="ghost" icon="i-lucide-list-filter" :label="setup?.rules.length ? `Rules (${setup.rules.length})` : 'Rules'" title="See and edit the rules that suggest accounts" to="/accounting/rules" />
        <UButton v-if="isTrust" color="neutral" variant="outline" icon="i-lucide-scale" label="Reconcile in Trust" to="/trust?tab=reconcile" />
        <UButton v-else color="neutral" variant="outline" icon="i-lucide-scale" label="Reconcile" @click="reconcileOpen = true" />
        <UButton v-if="anyFeed" color="neutral" variant="outline" icon="i-lucide-refresh-cw" label="Check the bank" :loading="syncing" @click="syncFeed" />
        <UButton color="neutral" variant="outline" icon="i-lucide-upload" label="Bring in a file" @click="importOpen = true" />
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <UTabs v-model="view" :items="VIEWS" :content="false" size="xs" />
      <UTabs v-model="direction" :items="DIRECTIONS" :content="false" size="xs" />
      <UInput v-model="q" icon="i-lucide-search" placeholder="Search description, name or amount" class="w-full sm:w-64" aria-label="Search transactions" />
    </div>

    <div v-if="feed?.pending.length" class="rounded-lg border border-dashed border-default text-sm">
      <button type="button" class="flex w-full items-center gap-2 px-4 py-2 text-left" :aria-expanded="pendingOpen" @click="pendingOpen = !pendingOpen">
        <UIcon :name="pendingOpen ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="text-muted" />
        <span class="font-medium">{{ feed.pending.length }} pending at the bank</span>
        <span class="flex-1 truncate text-xs text-muted">{{ formatCents(Math.abs(feed.pending.reduce((n, p) => n + p.amountCents, 0))) }} net · these come in to review once they post</span>
      </button>
      <div v-if="pendingOpen" class="border-t border-dashed border-default">
        <div v-for="p in feed.pending" :key="p.id" class="grid grid-cols-[5.5rem_minmax(0,1fr)_auto] gap-x-4 px-4 py-1.5 text-muted">
          <span class="whitespace-nowrap">{{ date(p.date) }}</span>
          <span class="truncate" :title="p.description">{{ p.description }}</span>
          <span class="text-right tabular-nums">{{ money(p.amountCents) }}</span>
        </div>
      </div>
    </div>

    <UAlert v-if="isTrust" color="neutral" variant="subtle" icon="i-lucide-shield" title="Trust lines are matched, never entered here" description="Record each deposit and payment on its matter in Trust. Then match the bank's line to it here, so every dollar stays tied to a client." />

    <div ref="columns" class="flex flex-col xl:flex-row gap-5 xl:gap-0 items-start" :class="resizing ? 'select-none cursor-col-resize' : ''">
      <div class="w-full xl:flex-1 min-w-0 space-y-3">
        <div v-if="ticked.length" class="flex flex-wrap items-center gap-2 rounded-lg border border-default bg-elevated/50 px-3 py-2 text-sm">
          <span class="font-medium">{{ ticked.length }} ticked</span>
          <PickOrAdd v-model="bulkAccount" kind="account" @created="refreshSetup()" :items="choices" placeholder="Choose an account for all of them" size="sm" class="w-72" aria-label="Account for the ticked lines" />
          <UButton size="sm" :label="`Enter ${ticked.length}`" :disabled="!bulkAccount" :loading="busy === 'bulk'" @click="enterTicked" />
          <UButton size="sm" color="neutral" variant="outline" icon="i-lucide-eye-off" label="Leave out" :disabled="busy === 'bulk'" @click="leaveOutTicked" />
          <span class="flex-1" />
          <UButton size="sm" color="neutral" variant="ghost" label="Clear" @click="ticked = []" />
        </div>

        <UCard :ui="{ body: 'p-0 sm:p-0' }">
          <div v-if="linesError" class="flex flex-col items-center gap-3 py-10 text-sm text-muted">
            These lines could not be loaded.
            <UButton color="neutral" variant="outline" label="Try again" @click="refreshLines()" />
          </div>
          <div v-else-if="ordered.length" class="overflow-x-auto text-sm">
            <div class="grid items-center gap-x-4 px-4 h-9 border-b border-default bg-elevated/50 font-medium text-muted" :class="cols">
              <span v-if="view === 'new' && !selected" />
              <span>Date</span>
              <span>Description</span>
              <span class="text-right">Amount</span>
              <span>{{ view === 'new' ? 'What it is' : view === 'done' ? 'Where it went' : 'Why' }}</span>
              <span v-if="!selected" />
            </div>

            <template v-for="s in sections" :key="s.key">
              <div v-if="s.title" class="flex items-center gap-3 px-4 py-2 border-b border-default" :class="['bg-elevated/25', selected ? '' : view === 'new' ? 'min-w-[48rem]' : '']">
                <span class="font-medium text-highlighted">{{ s.title }}</span>
                <span class="flex-1 truncate text-muted">{{ s.rows.length }} {{ s.rows.length === 1 ? 'line' : 'lines' }}<template v-if="!selected"> · {{ s.note }}</template></span>
                <UButton v-if="s.key === 'ready' && acceptable.length > 1" size="xs" icon="i-lucide-check-check" :label="`Accept all ${acceptable.length}`" :loading="busy === 'all'" @click="acceptAll" />
              </div>

              <div
                v-for="l in s.rows"
                :id="`bank-line-${l.id}`"
                :key="l.id"
                class="grid items-center gap-x-4 px-4 py-2.5 min-h-14 border-b border-default last:border-b-0"
                :class="[cols, view === 'new' ? 'cursor-pointer' : '', l.id === selectedId ? 'bg-elevated shadow-[inset_3px_0_0_var(--ui-primary)]' : view === 'new' ? 'hover:bg-elevated/50' : '']"
                @click="view === 'new' && select(l)"
              >
                <span v-if="view === 'new' && !selected" class="flex" @click.stop>
                  <UCheckbox v-if="kindOf(l) === 'none' && !isTrust" :model-value="ticked.includes(l.id)" :aria-label="`Tick ${bankDisplayName(l.description)}`" @update:model-value="tick(l.id)" />
                </span>
                <span class="text-muted whitespace-nowrap">{{ date(l.postedOn) }}</span>
                <div class="min-w-0">
                  <div class="font-medium text-highlighted truncate">
                    {{ bankDisplayName(l.description) }}
                  </div>
                  <div v-if="l.checkNumber || !sameName(l)" class="text-xs text-muted truncate" :title="l.description">
                    <template v-if="!sameName(l)">{{ l.description }}</template><span v-if="l.checkNumber">{{ sameName(l) ? '' : ' · ' }}Check {{ l.checkNumber }}</span>
                  </div>
                </div>
                <span class="text-right tabular-nums font-medium text-highlighted">{{ money(l.amountCents) }}</span>

                <template v-if="view === 'new'">
                  <div class="min-w-0" @click.stop="selected && select(l)">
                    <template v-if="kindOf(l) !== 'none'">
                      <span class="block truncate text-highlighted">{{ KIND[kindOf(l) as 'match'].label }}</span>
                      <div v-if="!selected" class="text-xs text-muted truncate" :title="hintText(l)">
                        {{ hintText(l) }}
                      </div>
                    </template>
                    <span v-else-if="selected || isTrust" class="text-xs text-muted">{{ isTrust ? 'No trust entry for this amount yet' : 'Not recognised' }}</span>
                    <PickOrAdd v-else v-model="chosen[l.id]" kind="account" @created="refreshSetup()" :account-type="l.amountCents > 0 ? 'income' : 'expense'" :items="choices" placeholder="Choose an account" size="sm" class="w-full" :aria-label="`Account for ${bankDisplayName(l.description)}`" />
                  </div>
                  <div v-if="!selected" class="flex justify-end items-center gap-1" @click.stop>
                    <UButton v-if="kindOf(l) !== 'none'" size="xs" color="neutral" variant="outline" :label="oneClick(l) ? KIND[kindOf(l) as 'match'].action : 'Choose'" :loading="busy === l.id" @click="accept(l)" />
                    <UButton v-else-if="isTrust" size="xs" color="neutral" variant="subtle" label="Find it" @click="select(l)" />
                    <UButton v-else size="xs" color="neutral" variant="outline" label="Enter" :loading="busy === l.id" @click="enter(l)" />
                    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-panel-right-open" :aria-label="`Open ${bankDisplayName(l.description)}`" @click="select(l)" />
                  </div>
                </template>
                <template v-else>
                  <div class="min-w-0 truncate text-muted">
                    <UBadge v-if="l.status === 'matched'" color="neutral" variant="outline" size="sm" label="Matched" class="mr-1" />{{ l.postedTo.join(', ') }}{{ payeeName(l.payeeId) ? ` · ${payeeName(l.payeeId)}` : '' }}{{ l.expenseId ? ' · on a matter' : '' }}{{ l.note ? ` (${l.note})` : '' }}
                  </div>
                  <div class="flex justify-end">
                    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-undo-2" label="Undo" :loading="busy === l.id" @click="undo(l.id)" />
                  </div>
                </template>
              </div>
            </template>
          </div>
          <div v-else-if="status !== 'pending'" class="flex flex-col items-center text-center gap-2 py-14 px-4">
            <UIcon :name="view === 'new' && account?.latest && !q && direction === 'all' ? 'i-lucide-circle-check' : 'i-lucide-inbox'" class="size-6" :class="view === 'new' && account?.latest && !q && direction === 'all' ? 'text-success' : 'text-dimmed'" />
            <p class="font-medium">
              {{ q || direction !== 'all' ? 'No lines match.' : view === 'new' ? (account?.latest ? 'Nothing left to review.' : 'Nothing here yet.') : view === 'done' ? 'Nothing has been entered or matched yet.' : 'Nothing has been left out.' }}
            </p>
            <p v-if="view === 'new' && !q && direction === 'all'" class="text-sm text-muted">
              {{ account?.latest ? 'Bring in a newer file when the bank has more.' : 'Download the activity file from the bank and bring it in.' }}
            </p>
          </div>
        </UCard>

        <UCard v-if="view === 'new' && recent.length" :ui="{ body: 'p-0 sm:p-0' }">
          <div class="px-4 py-2 border-b border-default bg-elevated/25 text-sm font-medium text-highlighted">
            Just done
          </div>
          <ul class="divide-y divide-default text-sm">
            <li v-for="r in recent" :key="r.id" class="flex items-center gap-4 px-4 py-2 text-muted">
              <UIcon name="i-lucide-check" class="text-success shrink-0" />
              <span class="font-medium truncate">{{ r.name }}</span>
              <span class="flex-1 truncate">{{ r.what }}</span>
              <span class="tabular-nums">{{ money(r.amountCents) }}</span>
              <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-undo-2" label="Undo" :loading="busy === r.id" @click="undo(r.id)" />
            </li>
          </ul>
        </UCard>

        <p v-if="view === 'new' && ordered.length" class="text-xs text-muted">
          Click a line to open it beside the list. <UKbd value="↑" /> <UKbd value="↓" /> move between lines, <UKbd value="Enter" /> does the main action, <UKbd value="X" /> leaves a line out, <UKbd value="Esc" /> closes the panel.
        </p>
      </div>

      <Transition name="bank-panel">
        <div
          v-if="selected"
          class="bank-panel relative w-full shrink-0 order-first xl:order-none xl:sticky xl:top-4 xl:ml-5"
          :style="{ '--panel-w': `${panelWidth}px` }"
        >
          <div
            role="separator"
            aria-orientation="vertical"
            :aria-valuenow="panelWidth"
            aria-label="Panel width. Drag, or use the left and right arrow keys."
            tabindex="0"
            title="Drag to make the panel wider or narrower. Double-click to reset."
            class="hidden xl:flex absolute -left-4 top-0 bottom-0 w-3 cursor-col-resize items-center justify-center group z-10 focus:outline-none"
            @pointerdown="startResize"
            @dblclick="panelWidth = PANEL_DEFAULT"
            @keydown="resizeKey"
          >
            <span class="h-12 w-1 rounded-full bg-default transition-colors group-hover:bg-primary group-focus-visible:bg-primary" :class="resizing ? 'bg-primary' : 'bg-accented'" />
          </div>
          <BankLinePanel
            ref="panel" class="w-full xl:w-(--panel-w)"
            :line="selected" :similar="similar" :accounts="choices" :payees="setup?.payees ?? []" :matters="setup?.matters ?? []" :start="start" :trust="isTrust"
            :open-invoices="setup?.openInvoices ?? []" :open-bills="setup?.openBills ?? []" :advance-account-id="setup?.ledger.find(a => a.systemKey === 'client_costs_advanced')?.id"
            :can-pay-invoices="account?.kind === 'checking'" @done="panelDone" @skip="step(1)" @close="select(null)" @added="refreshSetup()" @rule="openRule"
          />
        </div>
      </Transition>
    </div>

    <BankRuleModal v-model:open="ruleOpen" :rule="ruleDraft" :accounts="choices" :payees="setup?.payees ?? []" :bank-accounts="setup?.accounts ?? []" @saved="reload()" @added="refreshSetup()" />

    <BankImportModal v-model:open="importOpen" :account="account" @saved="imported" />
    <BankReconcileModal v-model:open="reconcileOpen" :account="account" @saved="reconciled" />
  </div>
</template>

<style scoped>
/* The panel slides in from the right. On wide screens it also grows from no width, so the list makes room smoothly. */
.bank-panel-enter-active,
.bank-panel-leave-active {
  transition: opacity 160ms ease-out, transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.bank-panel-enter-from,
.bank-panel-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}
@media (min-width: 1280px) {
  .bank-panel {
    width: var(--panel-w);
  }
  .bank-panel-enter-active,
  .bank-panel-leave-active {
    overflow: hidden;
    transition: width 200ms cubic-bezier(0.2, 0.8, 0.2, 1), margin-left 200ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 160ms ease-out, transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  .bank-panel-enter-from,
  .bank-panel-leave-to {
    width: 0;
    margin-left: 0;
    opacity: 0;
    transform: translateX(24px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .bank-panel-enter-active,
  .bank-panel-leave-active {
    transition: none;
  }
}
</style>
