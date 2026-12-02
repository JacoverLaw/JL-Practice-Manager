<script setup lang="ts">
import { formatCents } from '#shared/practice'

/** Bring in a transactions file downloaded from the bank: read it, show what it holds, then save. */
const props = defineProps<{ account: { id: string, name: string, kind: string } | null }>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ saved: [added: number] }>()

interface Preview {
  rowsRead: number, added: number, duplicates: number, fromFeed: number, from: string, to: string
  moneyInCents: number, moneyOutCents: number
  skipped: { line: number, reason: string }[]
  columns: { date: string, description: string, amount: string }
  sample: { postedOn: string, description: string, amountCents: number }[]
}
const file = ref<{ name: string, text: string } | null>(null)
const flip = ref(false)
const preview = ref<Preview | null>(null)
const busy = ref(false)
const error = ref('')
watch(open, (on) => {
  if (!on) return
  file.value = null
  preview.value = null
  flip.value = false
  error.value = ''
})

async function send(save: boolean) {
  if (!props.account || !file.value) return
  busy.value = true
  error.value = ''
  try {
    const result = await $fetch<Preview & { saved: boolean }>(`/api/bank/accounts/${props.account.id}/import`, {
      method: 'POST', body: { fileName: file.value.name, text: file.value.text, flip: flip.value, preview: !save }
    })
    if (save) {
      open.value = false
      emit('saved', result.added)
    }
    else preview.value = result
  }
  catch (e: any) {
    preview.value = null
    error.value = e?.data?.statusMessage || 'Could not read this file'
  }
  finally {
    busy.value = false
  }
}
async function chosen(event: Event) {
  const f = (event.target as HTMLInputElement).files?.[0]
  if (!f) return
  file.value = { name: f.name, text: await f.text() }
  await send(false)
}
watch(flip, () => send(false))

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const date = (d: string) => day.format(new Date(`${d}T00:00:00Z`))
</script>

<template>
  <UModal v-model:open="open" :title="`Bring in transactions: ${account?.name ?? ''}`" description="Download the activity file (CSV) from the bank's website and choose it here. Lines already brought in are skipped, so overlapping dates are safe." :ui="{ content: 'sm:max-w-2xl' }">
    <template #body>
      <div class="space-y-4">
        <input type="file" accept=".csv,text/csv,text/plain" aria-label="Transactions file" class="block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-elevated file:px-3 file:py-1.5 file:text-sm file:font-medium" @change="chosen">
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />

        <template v-if="preview">
          <dl class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
            <div>
              <dt class="text-muted">
                New
              </dt>
              <dd class="text-lg font-semibold">
                {{ preview.added }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                Already here
              </dt>
              <dd class="text-lg font-semibold">
                {{ preview.duplicates }}
              </dd>
              <dd v-if="preview.fromFeed" class="text-xs text-muted">
                {{ preview.fromFeed }} from the bank feed
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                Money in
              </dt>
              <dd class="text-lg font-semibold tabular-nums">
                {{ formatCents(preview.moneyInCents) }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                {{ account?.kind === 'credit_card' ? 'Charges' : 'Money out' }}
              </dt>
              <dd class="text-lg font-semibold tabular-nums">
                {{ formatCents(preview.moneyOutCents) }}
              </dd>
            </div>
          </dl>
          <p class="text-sm text-muted">
            {{ date(preview.from) }} to {{ date(preview.to) }}. Read from the columns "{{ preview.columns.date }}", "{{ preview.columns.description }}" and "{{ preview.columns.amount }}".
          </p>
          <ul v-if="preview.sample.length" class="divide-y divide-default rounded-md border border-default text-sm">
            <li v-for="(s, i) in preview.sample" :key="i" class="flex gap-3 px-3 py-1.5">
              <span class="text-muted whitespace-nowrap">{{ date(s.postedOn) }}</span>
              <span class="flex-1 truncate">{{ s.description }}</span>
              <span class="tabular-nums" :class="s.amountCents > 0 ? 'text-success' : ''">{{ s.amountCents > 0 ? '+' : '−' }}{{ formatCents(Math.abs(s.amountCents)) }}</span>
            </li>
          </ul>
          <USwitch v-model="flip" size="sm" label="These look backwards" :description="account?.kind === 'credit_card' ? 'Turn on if charges show as money in.' : 'Turn on if payments show as money in.'" />
          <UAlert v-if="preview.skipped.length" color="warning" variant="subtle" :title="`${preview.skipped.length} line${preview.skipped.length === 1 ? '' : 's'} could not be read`" :description="preview.skipped.slice(0, 3).map(s => `Line ${s.line}: ${s.reason}`).join('. ')" />
        </template>

        <div class="flex justify-end gap-2">
          <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
          <UButton :label="preview?.added ? `Bring in ${preview.added}` : 'Nothing new to bring in'" :loading="busy" :disabled="!preview?.added" @click="send(true)" />
        </div>
      </div>
    </template>
  </UModal>
</template>
