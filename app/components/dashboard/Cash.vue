<script setup lang="ts">
import type { WidgetData } from '~/utils/dashboard'

const props = defineProps<{ data: WidgetData<'cash'> }>()
const KIND = { checking: '', credit_card: 'Owed on the card', trust: 'Clients\' money' } as Record<string, string>
const detail = (a: WidgetData<'cash'>['accounts'][number]) => [
  KIND[a.kind],
  a.bankCents != null && a.bankCents !== a.booksCents ? `Books say ${dollars(a.booksCents)}` : ''
].filter(Boolean).join(' · ')

/** The operating account's balance in the books over 90 days. Drawn from zero, so its height is the balance. */
const W = 300
const H = 56
const chart = computed(() => {
  const t = props.data.trend
  if (t.length < 2) return null
  const lo = Math.min(0, ...t.map(p => p.cents))
  const hi = Math.max(0, ...t.map(p => p.cents))
  const y = (cents: number) => 2 + (hi - cents) / (hi - lo || 1) * (H - 4)
  const pts = t.map((p, i) => ({ ...p, x: i / (t.length - 1) * W, y: y(p.cents) }))
  const line = pts.map(p => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L')
  return { pts, zero: y(0), line: `M${line}`, area: `M0 ${y(0)} L${line} L${W} ${y(0)} Z`, first: pts[0]!, last: pts.at(-1)! }
})

/** The day being pointed at, or stepped to with the arrow keys. */
const at = ref<number | null>(null)
const point = computed(() => at.value == null ? null : chart.value?.pts[at.value] ?? null)
function track(e: PointerEvent) {
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const n = chart.value!.pts.length - 1
  at.value = Math.min(n, Math.max(0, Math.round((e.clientX - box.left) / box.width * n)))
}
function step(by: number) {
  const n = chart.value!.pts.length - 1
  at.value = Math.min(n, Math.max(0, (at.value ?? n) + by))
}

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
  <div class="flex flex-col gap-3">
    <p v-if="!data.accounts.length" class="text-sm text-muted">
      No bank accounts yet.
    </p>
    <ul v-else class="divide-y divide-default">
      <DashboardRow
        v-for="a in data.accounts" :key="a.id" :label="a.name" :detail="detail(a)" :value="dollars(a.bankCents ?? a.booksCents)"
        :title="a.bankCents != null ? 'As the bank reports it' : 'In the books'"
      />
    </ul>
    <figure v-if="chart" class="border-t border-default pt-3">
      <figcaption class="text-xs text-muted mb-2">
        Operating in the books, last 90 days
      </figcaption>
      <div
        class="relative h-14 rounded-sm" tabindex="0" role="img"
        :aria-label="`Operating balance in the books: ${dollars(chart.first.cents)} on ${shortDay(chart.first.day)}, ${dollars(chart.last.cents)} on ${shortDay(chart.last.day)}`"
        @pointermove="track" @pointerdown="track" @pointerleave="at = null" @blur="at = null"
        @keydown.left.prevent="step(-1)" @keydown.right.prevent="step(1)"
      >
        <svg :viewBox="`0 0 ${W} ${H}`" preserveAspectRatio="none" class="size-full" aria-hidden="true">
          <path :d="chart.area" class="fill-orange-500/10" />
          <path :d="`M0 ${chart.zero} H${W}`" class="stroke-(--ui-border-accented)" vector-effect="non-scaling-stroke" />
          <path :d="chart.line" fill="none" class="stroke-orange-500" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
        </svg>
        <template v-if="point">
          <div class="absolute inset-y-0 w-px bg-accented pointer-events-none" :style="{ left: `${point.x / W * 100}%` }" />
          <div class="absolute size-2 -translate-1/2 rounded-full bg-orange-500 ring-2 ring-(--ui-bg) pointer-events-none" :style="{ left: `${point.x / W * 100}%`, top: `${point.y / H * 100}%` }" />
        </template>
      </div>
      <div class="flex justify-between gap-2 mt-1 text-xs text-muted tabular-nums" aria-live="polite">
        <span v-if="point" class="text-highlighted">{{ shortDay(point.day) }}: {{ dollars(point.cents) }}</span>
        <template v-else>
          <span>{{ shortDay(chart.first.day) }}: {{ dollars(chart.first.cents) }}</span>
          <span>{{ shortDay(chart.last.day) }}: {{ dollars(chart.last.cents) }}</span>
        </template>
      </div>
    </figure>
    <p class="text-xs text-muted">
      {{ ago ? `Bank feed synced ${ago}` : 'Balances are from the books' }}
    </p>
  </div>
</template>
