<script setup lang="ts">
import { formatCents } from '#shared/practice'
import type { ClioCostToBill } from '#shared/bills'

/**
 * Picks which costs copied from Clio the firm still owes the vendor for, and
 * puts them in Accounts payable. Each cost stays the one on its matter; only
 * the bill to pay is new.
 */
const props = defineProps<{ costs: ClioCostToBill[] }>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ done: [message: string] }>()

interface Pick { number: string, dueOn: string, vendorId: string | undefined }
const picked = ref<Record<string, Pick>>({})
const q = ref('')
const older = ref(false)
const busy = ref(false)
const error = ref('')
const vendors = ref<{ id: string, label: string }[]>([])

watch(open, (on) => {
  if (!on) return
  picked.value = {}
  q.value = ''
  older.value = false
  error.value = ''
  if (props.costs.some(c => !c.vendorId) && !vendors.value.length) {
    $fetch<{ payees: { id: string, label: string }[] }>('/api/bills/form').then(r => vendors.value = r.payees).catch(() => {})
  }
})

// An unpaid vendor bill is rarely older than this; the rest are one tick away.
const RECENT_DAYS = 180
const since = computed(() => new Date(Date.parse(`${today()}T00:00:00Z`) - RECENT_DAYS * 86_400_000).toISOString().slice(0, 10))
const olderCount = computed(() => props.costs.filter(c => c.incurredOn < since.value).length)
const rows = computed(() => {
  const s = q.value.trim().toLowerCase()
  return props.costs.filter((c) => {
    if (picked.value[c.id]) return true
    if (s) return `${c.vendor ?? ''} ${c.description} ${c.matter} ${(c.amountCents / 100).toFixed(2)} ${formatCents(c.amountCents)}`.toLowerCase().includes(s)
    return older.value || c.incurredOn >= since.value
  })
})
const chosen = computed(() => props.costs.filter(c => picked.value[c.id]))
const total = computed(() => chosen.value.reduce((n, c) => n + c.amountCents, 0))
function toggle(id: string) {
  error.value = ''
  if (picked.value[id]) {
    const { [id]: _, ...rest } = picked.value
    picked.value = rest
  }
  else picked.value = { ...picked.value, [id]: { number: '', dueOn: '', vendorId: undefined } }
}

async function save() {
  error.value = ''
  const missing = chosen.value.find(c => !c.vendorId && !picked.value[c.id]!.vendorId)
  if (missing) return void (error.value = `Choose the vendor for the ${formatCents(missing.amountCents)} cost dated ${date(missing.incurredOn)}`)
  const early = chosen.value.find(c => picked.value[c.id]!.dueOn && picked.value[c.id]!.dueOn < c.incurredOn)
  if (early) return void (error.value = `The due date for the ${formatCents(early.amountCents)} cost is before the cost's own date, ${date(early.incurredOn)}`)
  busy.value = true
  try {
    const { added } = await $fetch('/api/bills/clio-costs', {
      method: 'POST',
      body: { costs: chosen.value.map(c => ({ expenseId: c.id, vendorId: c.vendorId ? null : picked.value[c.id]!.vendorId ?? null, number: picked.value[c.id]!.number || null, dueOn: picked.value[c.id]!.dueOn || null })) }
    })
    open.value = false
    emit('done', added === 1 ? '1 cost added to Accounts payable' : `${added} costs added to Accounts payable`)
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not add these'
  }
  finally {
    busy.value = false
  }
}

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const date = (d: string) => day.format(new Date(`${d}T00:00:00Z`))
</script>

<template>
  <UModal v-model:open="open" title="Add from Clio costs" description="Tick the costs the firm still owes the vendor for. Each one stays the cost already on its matter." :ui="{ content: 'sm:max-w-3xl' }">
    <template #body>
      <div class="space-y-4">
        <UAlert color="warning" variant="subtle" icon="i-lucide-triangle-alert" title="Tick only what Clio Accounting shows as unpaid" description="The copy from Clio does not say which costs were paid. Go by Funds Out in Clio Accounting: ticking one that was already paid would show it as owed again." />
        <div class="flex flex-wrap items-center gap-3">
          <UInput v-model="q" icon="i-lucide-search" placeholder="Search vendor, matter or amount" class="flex-1 min-w-56" />
          <UCheckbox v-if="olderCount" v-model="older" :label="`Show ${olderCount} from before ${date(since)}`" />
        </div>
        <ul v-if="rows.length" class="divide-y divide-default rounded-lg border border-default max-h-96 overflow-y-auto">
          <li v-for="c in rows" :key="c.id" class="px-3 py-2.5 text-sm" :class="picked[c.id] ? 'bg-primary/5' : ''">
            <label class="flex items-start gap-3 cursor-pointer">
              <UCheckbox :model-value="!!picked[c.id]" class="mt-0.5" :aria-label="`${c.vendor ?? 'No vendor'}, ${formatCents(c.amountCents)}, ${date(c.incurredOn)}`" @update:model-value="toggle(c.id)" />
              <span class="flex-1 min-w-0">
                <span class="block font-medium text-highlighted">{{ c.vendor ?? 'No vendor in Clio' }}</span>
                <span class="block truncate">{{ c.description }}</span>
                <span class="block text-xs text-muted truncate">{{ date(c.incurredOn) }} · {{ c.matter }}{{ c.invoiced ? ' · invoiced to the client' : '' }}</span>
                <span v-if="c.sameAsBill" class="block text-xs text-warning">
                  An expense for the same amount from this vendor{{ c.sameAsBill.number ? `, No. ${c.sameAsBill.number},` : '' }} was already entered here, dated {{ date(c.sameAsBill.billedOn) }}. If it is the same invoice, do not tick this.
                </span>
              </span>
              <span class="tabular-nums font-medium">{{ formatCents(c.amountCents) }}</span>
            </label>
            <div v-if="picked[c.id]" class="grid sm:grid-cols-2 gap-3 mt-2 pl-7">
              <UFormField v-if="!c.vendorId" label="Vendor" required class="sm:col-span-2">
                <PickOrAdd v-model="picked[c.id]!.vendorId" kind="vendor" :items="vendors" placeholder="Choose who is owed" class="w-full" />
              </UFormField>
              <UFormField label="Their invoice number" hint="Optional">
                <UInput v-model="picked[c.id]!.number" class="w-full" />
              </UFormField>
              <UFormField label="Due" hint="Optional">
                <UInput v-model="picked[c.id]!.dueOn" type="date" class="w-full" />
              </UFormField>
            </div>
          </li>
        </ul>
        <p v-else class="text-sm text-muted text-center py-8">
          {{ q ? 'No costs match that search.' : 'No recent costs from Clio.' }}
        </p>
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <div class="flex items-center gap-2">
          <span class="text-sm text-muted">{{ chosen.length ? `${chosen.length} ticked, ${formatCents(total)}` : 'Nothing ticked' }}</span>
          <span class="flex-1" />
          <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
          <UButton label="Add to Accounts payable" :disabled="!chosen.length" :loading="busy" @click="save" />
        </div>
      </div>
    </template>
  </UModal>
</template>
