<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

const props = defineProps<{ data: WidgetData<'cash'> }>()
const KIND = { checking: '', credit_card: 'owed on the card', trust: "clients' money" } as Record<string, string>

/** The operating account's balance in the books over 90 days, as an area under a line. */
const path = computed(() => {
  const t = props.data.trend
  if (t.length < 2) return null
  const vals = t.map(p => p.cents)
  const lo = Math.min(...vals)
  const hi = Math.max(...vals)
  const span = hi - lo || 1
  const pts = t.map((p, i) => `${(i / (t.length - 1) * 300).toFixed(1)} ${(62 - (p.cents - lo) / span * 54).toFixed(1)}`)
  return { line: `M${pts.join(' L')}`, area: `M0 70 L${pts.join(' L')} L300 70 Z`, from: t[0]!.cents, to: t[t.length - 1]!.cents }
})
const ago = computed(() => {
  if (!props.data.syncedAt) return null
  const mins = Math.round((Date.now() - new Date(props.data.syncedAt).getTime()) / 60000)
  if (mins < 2) return 'just now'
  if (mins < 90) return `${mins} minutes ago`
  const h = Math.round(mins / 60)
  return h < 36 ? `${h} hours ago` : `${Math.round(h / 24)} days ago`
})
</script>

<template>
  <div class="flex flex-col gap-3 flex-1">
    <svg
      v-if="path" viewBox="0 0 300 70" preserveAspectRatio="none" class="w-full h-16"
      role="img" :aria-label="`Operating balance in the books over the last 90 days, from ${dollars(path.from)} to ${dollars(path.to)}`"
    >
      <path :d="path.area" class="fill-orange-100 dark:fill-orange-950" />
      <path :d="path.line" fill="none" class="stroke-orange-600" stroke-width="2" vector-effect="non-scaling-stroke" />
    </svg>
    <p v-if="!data.accounts.length" class="text-sm text-muted">No bank accounts yet.</p>
    <ul class="divide-y divide-default text-sm">
      <li v-for="a in data.accounts" :key="a.id" class="flex justify-between gap-3 py-1.5">
        <span class="min-w-0">
          <span class="truncate">{{ a.name }}</span>
          <span v-if="KIND[a.kind]" class="text-muted"> ({{ KIND[a.kind] }})</span>
          <span v-if="a.bankCents != null && a.bankCents !== a.booksCents" class="block text-xs text-muted">Books say {{ dollars(a.booksCents) }}</span>
        </span>
        <span class="tabular-nums" :title="a.bankCents != null ? 'As the bank reports it' : 'In the books'">{{ dollars(a.bankCents ?? a.booksCents) }}</span>
      </li>
    </ul>
    <div class="text-xs text-muted mt-auto">{{ ago ? `Bank feed synced ${ago}` : 'Balances are from the books' }}</div>
  </div>
</template>
