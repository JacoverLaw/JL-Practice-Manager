<script setup lang="ts">
import { INTAKE_OPEN_STAGES, INTAKE_STAGES } from '#shared/intake'
import type { DataColumn } from '~/utils/table'

definePageMeta({ area: 'practice' })

interface Row {
  id: string
  title: string
  stage: keyof typeof INTAKE_STAGES
  source: string | null
  referredBy: string | null
  contactName: string
  contactType: 'person' | 'company'
  personName: string | null
  createdAt: string
  updatedAt: string
  closedAt: string | null
  closedReason: string | null
  matterId: string | null
  next: string
}

const route = useRoute()
const showClosed = ref(route.query.closed === 'true')
const { data, status, error, refresh } = await useFetch<{ rows: Row[] }>('/api/intakes', { query: computed(() => ({ closed: String(showClosed.value) })) })
const { data: closedData } = await useFetch<{ rows: Row[] }>('/api/intakes', { query: { closed: 'true' } })

const adding = ref(route.query.new === '1')
const fromResponse = ref<string | null>(null)

// The intake form, read once when the page opens.
const { data: formState, refresh: refreshForm } = useLazyFetch('/api/intake-sources/form', { server: false })
const formOpen = ref(false)
const newResponses = computed(() => formState.value?.responses.length ?? 0)
function useResponse(id: string) {
  fromResponse.value = id
  formOpen.value = false
  adding.value = true
}
function newProspect() {
  fromResponse.value = null
  adding.value = true
}
watch(() => route.query.new, (v) => { if (v === '1') adding.value = true })
const columns = computed(() => INTAKE_OPEN_STAGES.map(stage => ({
  stage,
  ...INTAKE_STAGES[stage],
  items: (data.value?.rows ?? []).filter(r => r.stage === stage)
})))

const year = new Date().getFullYear()
const closedThisYear = computed(() => {
  const rows = (closedData.value?.rows ?? []).filter(r => r.closedAt && new Date(r.closedAt).getFullYear() === year)
  return {
    converted: rows.filter(r => r.stage === 'converted').length,
    notHired: rows.filter(r => r.stage === 'not_hired').length,
    declined: rows.filter(r => r.stage === 'declined').length
  }
})

function age(iso: string) {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)
  return days <= 0 ? 'Today' : days === 1 ? '1 day' : `${days} days`
}
const closedColumns: DataColumn<Row>[] = [
  { accessorKey: 'contactName', header: 'Prospect', wrap: true },
  { accessorKey: 'title', header: 'What they needed', wrap: true },
  { id: 'outcome', accessorFn: r => INTAKE_STAGES[r.stage].label, header: 'Outcome' },
  { id: 'closed', accessorFn: r => r.closedAt ? new Date(r.closedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '', header: 'Closed' }
]
const tone = (next: string) => next === 'Open as client' ? 'success' : (next.startsWith('Waiting') ? 'neutral' : 'warning')

async function onSaved(i: { id: string }) {
  await navigateTo(`/intake/${i.id}`)
}
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Intake">
        <template #right>
          <UButton
            :color="newResponses ? 'primary' : 'neutral'"
            :variant="newResponses ? 'soft' : 'outline'"
            icon="i-lucide-clipboard-list"
            :label="formState?.form ? (newResponses ? `${newResponses} new form ${newResponses === 1 ? 'response' : 'responses'}` : 'Intake form') : 'Connect intake form'"
            @click="formOpen = true"
          />
          <UButton icon="i-lucide-plus" label="New prospect" @click="newProspect" />
        </template>
      </AppNavbar>
      <UDashboardToolbar class="flex-wrap py-2 gap-x-6">
        <p class="text-sm text-muted">
          People who may hire you, from first contact until they are a client.
        </p>
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <span v-if="!showClosed" class="text-muted">
            This year: {{ closedThisYear.converted }} became clients · {{ closedThisYear.notHired }} not hired · {{ closedThisYear.declined }} declined
          </span>
          <USwitch v-model="showClosed" label="Show closed" />
        </div>
      </UDashboardToolbar>
    </template>

    <template #body>
      <UAlert
        v-if="error && !showClosed"
        color="error"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        title="Prospects could not be loaded."
        :actions="[{ label: 'Try again', color: 'neutral', variant: 'outline', onClick: () => refresh() }]"
      />
      <div v-else-if="!showClosed" class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4 items-start">
        <section v-for="c in columns" :key="c.stage" class="rounded-lg border border-default bg-elevated/50 p-3 space-y-2">
          <div class="flex items-baseline justify-between">
            <h2 class="font-semibold text-sm">
              {{ c.label }}
            </h2>
            <span class="text-sm text-muted tabular-nums">{{ c.items.length }}</span>
          </div>
          <p class="text-xs text-muted">
            {{ c.hint }}
          </p>
          <NuxtLink
            v-for="p in c.items"
            :key="p.id"
            :to="`/intake/${p.id}`"
            class="block rounded-md border border-default bg-default p-3 hover:border-accented"
          >
            <div class="font-medium text-highlighted text-sm wrap-anywhere">
              {{ p.contactName }}
            </div>
            <div class="text-sm text-muted">
              {{ p.title }}<span v-if="p.personName"> · {{ p.personName }}</span>
            </div>
            <div class="mt-2 flex items-center justify-between gap-2">
              <UBadge :color="tone(p.next)" variant="subtle" size="sm" :label="p.next" />
              <span class="text-xs text-muted">{{ age(p.createdAt) }}</span>
            </div>
          </NuxtLink>
          <p v-if="!c.items.length" class="text-xs text-dimmed py-2">
            Nobody here.
          </p>
        </section>
      </div>

      <div v-else>
        <DataTable
          name="intake-closed"
          :data="data?.rows ?? []"
          :columns="closedColumns"
          :loading="status === 'pending'"
          :failed="!!error"
          @retry="refresh()"
          @select="(_e, row) => navigateTo(`/intake/${row.original.id}`)"
        >
          <template #outcome-cell="{ row }">
            <UBadge :color="row.original.stage === 'converted' ? 'success' : 'neutral'" variant="subtle" :label="INTAKE_STAGES[row.original.stage].label" />
            <span v-if="row.original.closedReason" class="ml-2 text-muted">{{ row.original.closedReason }}</span>
          </template>
          <template #empty>
            <div class="py-10 text-center text-muted">
              No closed prospects yet.
            </div>
          </template>
        </DataTable>
      </div>

      <IntakeNewModal v-model:open="adding" :form-response-id="fromResponse" @saved="onSaved" />
      <IntakeFormPanel v-model:open="formOpen" :state="formState ?? null" @use="useResponse" @changed="refreshForm" />
    </template>
  </UDashboardPanel>
</template>
