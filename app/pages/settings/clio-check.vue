<script setup lang="ts">
import { formatCents } from '#shared/practice'

definePageMeta({ area: 'settings' })

type Unit = 'count' | 'cents' | 'minutes'
interface Difference { name: string, clio: number, app: number }
interface Check {
  at: string
  rows: { key: string, label: string, unit: Unit, clio: number, app: number, hint?: string }[]
  years: { year: string, billed: [number, number], collected: [number, number] | null, minutes: [number, number], expenses: [number, number] }[]
  owing: { same: number, differ: Difference[] }
  unbilled: { same: number, differ: Difference[] }
  missingInvoices: { number: string, client: string, totalCents: number, state: string }[]
  notes: string[]
  matches: boolean
}

const check = ref<Check | null>(null)
const busy = ref(false)
const error = ref('')
const when = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' })

const show = (v: number, unit: Unit) => unit === 'cents' ? formatCents(v) : unit === 'minutes' ? `${(v / 60).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} h` : v.toLocaleString()
const gap = (clio: number, app: number, unit: Unit) => {
  const d = app - clio
  return `${d > 0 ? '+' : '−'}${show(Math.abs(d), unit)}`
}

const yearCells = computed(() => (check.value?.years ?? []).map(y => ({
  year: y.year,
  cells: [
    { pair: y.billed, unit: 'cents' as Unit },
    { pair: y.collected, unit: 'cents' as Unit },
    { pair: y.minutes, unit: 'minutes' as Unit },
    { pair: y.expenses, unit: 'cents' as Unit }
  ]
})))

async function run() {
  busy.value = true
  error.value = ''
  try {
    check.value = await $fetch<Check>('/api/clio/check')
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not read from Clio.'
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Check against Clio" />
    </template>
    <template #body>
      <div class="max-w-4xl space-y-6">
        <p class="text-sm text-muted">
          Adds up the same totals from Clio and from this app and puts them side by side. It only reads; nothing is changed here or in Clio. Run it right after a copy from Clio, since anything entered in Clio since then will show as a difference.
        </p>

        <div class="flex items-center gap-3">
          <UButton icon="i-lucide-scale" :label="check ? 'Check again' : 'Check against Clio'" :loading="busy" @click="run" />
          <span v-if="busy" class="text-sm text-muted">Reading everything from Clio. This takes a minute or two.</span>
          <span v-else-if="check" class="text-sm text-muted">Checked {{ when.format(new Date(check.at)) }}</span>
        </div>

        <UAlert v-if="error" color="error" variant="subtle" :title="error" />

        <template v-if="check">
          <UAlert
            v-if="check.matches"
            color="success"
            variant="subtle"
            icon="i-lucide-check-circle"
            title="Everything matches Clio"
          />
          <UAlert
            v-else
            color="warning"
            variant="subtle"
            icon="i-lucide-triangle-alert"
            title="Some totals differ from Clio"
            description="The lines that differ are marked below."
          />

          <UAlert
            v-for="note in check.notes"
            :key="note"
            color="neutral"
            variant="subtle"
            :description="note"
          />

          <UCard :ui="{ body: 'p-0 sm:p-0' }">
            <template #header>
              <h2 class="font-semibold">
                Today
              </h2>
            </template>
            <div class="overflow-x-auto"><table class="w-full min-w-[34rem] text-sm">
              <thead class="bg-elevated/50 text-muted">
                <tr>
                  <th class="px-4 py-2 text-left font-medium" />
                  <th class="px-4 py-2 text-right font-medium">
                    Clio
                  </th>
                  <th class="px-4 py-2 text-right font-medium">
                    This app
                  </th>
                  <th class="px-4 py-2 text-right font-medium">
                    Difference
                  </th>
                </tr>
              </thead>
              <tbody class="divide-y divide-default">
                <tr v-for="r in check.rows" :key="r.key" :data-check="r.key">
                  <td class="px-4 py-2">
                    <span class="font-medium">{{ r.label }}</span>
                    <span v-if="r.hint && r.clio !== r.app" class="block text-xs text-muted">{{ r.hint }}</span>
                  </td>
                  <td class="px-4 py-2 text-right tabular-nums">
                    {{ show(r.clio, r.unit) }}
                  </td>
                  <td class="px-4 py-2 text-right tabular-nums">
                    {{ show(r.app, r.unit) }}
                  </td>
                  <td class="px-4 py-2 text-right tabular-nums">
                    <UIcon v-if="r.clio === r.app" name="i-lucide-check" class="text-success" />
                    <span v-else class="font-medium text-warning">{{ gap(r.clio, r.app, r.unit) }}</span>
                  </td>
                </tr>
              </tbody>
            </table></div>
          </UCard>

          <UCard :ui="{ body: 'p-0 sm:p-0' }">
            <template #header>
              <h2 class="font-semibold">
                By year
              </h2>
              <p class="text-sm text-muted">
                A check mark means both sides agree. Where they differ, Clio's figure is on top and this app's is below.
              </p>
            </template>
            <div class="overflow-x-auto"><table class="w-full min-w-[34rem] text-sm">
              <thead class="bg-elevated/50 text-muted">
                <tr>
                  <th class="px-4 py-2 text-left font-medium">
                    Year
                  </th>
                  <th class="px-4 py-2 text-right font-medium">
                    Invoiced
                  </th>
                  <th class="px-4 py-2 text-right font-medium">
                    Collected
                  </th>
                  <th class="px-4 py-2 text-right font-medium">
                    Hours
                  </th>
                  <th class="px-4 py-2 text-right font-medium">
                    Expenses
                  </th>
                </tr>
              </thead>
              <tbody class="divide-y divide-default">
                <tr v-for="y in yearCells" :key="y.year">
                  <td class="px-4 py-2 font-medium">
                    {{ y.year }}
                  </td>
                  <td v-for="(cell, i) in y.cells" :key="i" class="px-4 py-2 text-right tabular-nums">
                    <span v-if="!cell.pair" class="text-dimmed">n/a</span>
                    <span v-else-if="cell.pair[0] === cell.pair[1]">{{ show(cell.pair[0], cell.unit) }} <UIcon name="i-lucide-check" class="text-success align-middle" /></span>
                    <span v-else class="text-warning">
                      <span class="block">{{ show(cell.pair[0], cell.unit) }}</span>
                      <span class="block font-medium">{{ show(cell.pair[1], cell.unit) }}</span>
                    </span>
                  </td>
                </tr>
              </tbody>
            </table></div>
          </UCard>

          <UCard v-for="block in [{ title: 'Unpaid balance by client', what: 'clients', data: check.owing }, { title: 'Unbilled time and expenses by matter', what: 'matters', data: check.unbilled }]" :key="block.title" :ui="{ body: block.data.differ.length ? 'p-0 sm:p-0' : '' }">
            <template #header>
              <h2 class="font-semibold">
                {{ block.title }}
              </h2>
            </template>
            <p v-if="!block.data.differ.length" class="text-sm">
              <UIcon name="i-lucide-check" class="text-success align-middle" />
              All {{ block.data.same.toLocaleString() }} {{ block.what }} with a balance match Clio.
            </p>
            <template v-else>
              <div class="overflow-x-auto"><table class="w-full min-w-[34rem] text-sm">
                <thead class="bg-elevated/50 text-muted">
                  <tr>
                    <th class="px-4 py-2 text-left font-medium" />
                    <th class="px-4 py-2 text-right font-medium">
                      Clio
                    </th>
                    <th class="px-4 py-2 text-right font-medium">
                      This app
                    </th>
                    <th class="px-4 py-2 text-right font-medium">
                      Difference
                    </th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-default">
                  <tr v-for="d in block.data.differ" :key="d.name">
                    <td class="px-4 py-2">
                      {{ d.name }}
                    </td>
                    <td class="px-4 py-2 text-right tabular-nums">
                      {{ formatCents(d.clio) }}
                    </td>
                    <td class="px-4 py-2 text-right tabular-nums">
                      {{ formatCents(d.app) }}
                    </td>
                    <td class="px-4 py-2 text-right tabular-nums font-medium text-warning">
                      {{ gap(d.clio, d.app, 'cents') }}
                    </td>
                  </tr>
                </tbody>
              </table></div>
              <p class="px-4 py-2 text-xs text-muted">
                {{ block.data.same.toLocaleString() }} other {{ block.what }} match.
              </p>
            </template>
          </UCard>

          <UCard v-if="check.missingInvoices.length" :ui="{ body: 'p-0 sm:p-0' }">
            <template #header>
              <h2 class="font-semibold">
                Invoices in Clio that are not here
              </h2>
              <p class="text-sm text-muted">
                The preview of the Clio copy on the Integrations page says why each one was left out.
              </p>
            </template>
            <div class="overflow-x-auto"><table class="w-full min-w-[34rem] text-sm">
              <tbody class="divide-y divide-default">
                <tr v-for="m in check.missingInvoices" :key="m.number">
                  <td class="px-4 py-2 font-medium">
                    {{ m.number }}
                  </td>
                  <td class="px-4 py-2">
                    {{ m.client }}
                  </td>
                  <td class="px-4 py-2 text-muted">
                    {{ m.state.replace(/_/g, ' ') }}
                  </td>
                  <td class="px-4 py-2 text-right tabular-nums">
                    {{ formatCents(m.totalCents) }}
                  </td>
                </tr>
              </tbody>
            </table></div>
          </UCard>
        </template>
      </div>
    </template>
  </UDashboardPanel>
</template>
