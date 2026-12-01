<script setup lang="ts">
import { MATTER_ROLES, formatCents, parseDollars } from '#shared/practice'
import type { MatterForm } from '~/components/MatterFields.vue'

definePageMeta({ area: 'practice' })

type Role = typeof MATTER_ROLES[number]

const route = useRoute()
const toast = useToast()
const { data, refresh, error } = await useFetch(() => `/api/matters/${route.params.id}`)
if (error.value) throw createError({ statusCode: 404, statusMessage: 'Matter not found', fatal: true })
const { data: options, refresh: refreshOptions } = await useFetch('/api/practice/options')

const matter = computed(() => data.value!.matter)
const BILLING = { hourly: 'Hourly', flat_fee: 'Flat fee', mixed: 'Mixed' }
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

async function patch(body: Record<string, unknown>, done: string) {
  try {
    await $fetch(`/api/matters/${matter.value.id}`, { method: 'PATCH', body })
    await refresh()
    toast.add({ title: done, color: 'success' })
    return true
  }
  catch (e: any) {
    toast.add({ title: e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save', color: 'error' })
    return false
  }
}

const statusMenu = computed(() => [(options.value?.statuses ?? []).map(s => ({
  label: s.name,
  type: 'checkbox' as const,
  checked: s.id === matter.value.statusId,
  onSelect: () => { if (s.id !== matter.value.statusId) patch({ statusId: s.id }, `Status changed to ${s.name}`) }
}))])

// Edit dialog
const editing = ref(false)
const form = ref<MatterForm>(null!)
const saving = ref(false)
function startEdit() {
  const m = matter.value
  form.value = {
    title: m.title,
    statusId: m.statusId,
    practiceArea: m.practiceArea ?? undefined,
    description: m.description ?? '',
    billingMode: m.billingMode,
    hourlyRate: m.hourlyRateCents == null ? '' : (m.hourlyRateCents / 100).toFixed(2),
    flatFee: m.flatFeeCents == null ? '' : (m.flatFeeCents / 100).toFixed(2),
    openedOn: m.openedOn,
    tagIds: data.value!.tags.map(t => t.id)
  }
  editing.value = true
}
async function saveEdit() {
  saving.value = true
  const f = form.value
  const ok = await patch({
    title: f.title,
    statusId: f.statusId,
    practiceArea: f.practiceArea ?? null,
    description: f.description,
    billingMode: f.billingMode,
    hourlyRateCents: f.billingMode === 'flat_fee' ? null : parseDollars(f.hourlyRate),
    flatFeeCents: f.billingMode === 'hourly' ? null : parseDollars(f.flatFee),
    openedOn: f.openedOn,
    tagIds: f.tagIds
  }, 'Matter saved')
  saving.value = false
  if (ok) {
    editing.value = false
    await refreshOptions()
  }
}

// Parties
const currentParties = computed(() => data.value!.parties.map(p => ({ contactId: p.contactId, role: p.role as Role })))
const addingParty = ref(false)
const newParty = reactive<{ contactId: string | undefined, role: Role }>({ contactId: undefined, role: 'Opposing party' })
const { data: contactData, execute: loadContacts } = useFetch('/api/contacts', { query: { limit: 5000 }, immediate: false })
const contactItems = computed(() => (contactData.value?.rows ?? []).filter(c => c.id !== matter.value.clientId).map(c => ({ id: c.id, displayName: c.displayName })))
async function openAddParty() {
  newParty.contactId = undefined
  addingParty.value = true
  await loadContacts()
}
async function addParty() {
  if (!newParty.contactId) return
  if (await patch({ parties: [...currentParties.value, { contactId: newParty.contactId, role: newParty.role }] }, 'Party added')) {
    addingParty.value = false
  }
}
function removeParty(p: { contactId: string, role: string }) {
  return patch({ parties: currentParties.value.filter(x => !(x.contactId === p.contactId && x.role === p.role)) }, 'Party removed')
}
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <UDashboardNavbar :title="matter.title">
        <template #leading>
          <UButton icon="i-lucide-arrow-left" color="neutral" variant="ghost" to="/matters" aria-label="Back to matters" />
        </template>
        <template #trailing>
          <span class="font-mono text-sm text-muted" title="Matter number">#{{ matter.number }}</span>
          <UDropdownMenu :items="statusMenu">
            <UButton :color="(data!.status.color as any)" variant="subtle" size="xs" :label="data!.status.name" trailing-icon="i-lucide-chevron-down" />
          </UDropdownMenu>
        </template>
        <template #right>
          <UButton color="neutral" variant="outline" icon="i-lucide-pencil" label="Edit" @click="startEdit" />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="grid gap-6 lg:grid-cols-3">
        <div class="lg:col-span-2 space-y-6">
          <UCard>
            <template #header>
              <h2 class="font-semibold">
                Details
              </h2>
            </template>
            <dl class="grid sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
              <div>
                <dt class="text-muted">
                  Client
                </dt>
                <dd>
                  <ULink :to="`/contacts/${data!.client.id}`" class="text-primary font-medium">
                    {{ data!.client.displayName }}
                  </ULink>
                </dd>
              </div>
              <div>
                <dt class="text-muted">
                  Practice area
                </dt>
                <dd>{{ matter.practiceArea || 'Not set' }}</dd>
              </div>
              <div>
                <dt class="text-muted">
                  Billing
                </dt>
                <dd>
                  {{ BILLING[matter.billingMode] }}
                  <span v-if="matter.flatFeeCents != null"> · {{ formatCents(matter.flatFeeCents) }} flat</span>
                  <span v-if="matter.hourlyRateCents != null"> · {{ formatCents(matter.hourlyRateCents) }} per hour</span>
                </dd>
              </div>
              <div v-if="data!.templateName">
                <dt class="text-muted">
                  Package
                </dt>
                <dd>{{ data!.templateName }}</dd>
              </div>
              <div>
                <dt class="text-muted">
                  Responsible attorney
                </dt>
                <dd>{{ data!.responsible || 'Not set' }}</dd>
              </div>
              <div>
                <dt class="text-muted">
                  Opened
                </dt>
                <dd>{{ date.format(new Date(matter.openedOn)) }}</dd>
              </div>
              <div v-if="matter.closedOn">
                <dt class="text-muted">
                  Closed
                </dt>
                <dd>{{ date.format(new Date(matter.closedOn)) }}</dd>
              </div>
              <div class="sm:col-span-2">
                <dt class="text-muted">
                  Tags
                </dt>
                <dd class="flex flex-wrap gap-1.5 mt-0.5">
                  <UBadge v-for="t in data!.tags" :key="t.id" :color="(t.color as any)" variant="subtle" :label="t.name" />
                  <span v-if="!data!.tags.length">None</span>
                </dd>
              </div>
              <div v-if="matter.description" class="sm:col-span-2">
                <dt class="text-muted">
                  Description
                </dt>
                <dd class="whitespace-pre-line">
                  {{ matter.description }}
                </dd>
              </div>
            </dl>
          </UCard>

          <UCard>
            <template #header>
              <h2 class="font-semibold">
                Time and expenses
              </h2>
            </template>
            <TimeExpensePanel :matter-id="matter.id" />
          </UCard>

          <UCard id="trust">
            <template #header>
              <h2 class="font-semibold">
                Trust
              </h2>
            </template>
            <TrustLedger :matter-id="matter.id" />
          </UCard>

          <UCard>
            <template #header>
              <div class="flex items-center justify-between gap-3">
                <h2 class="font-semibold">
                  Conflict check
                </h2>
                <UBadge
                  v-if="data!.conflict"
                  :color="data!.conflict.matchCount ? 'warning' : 'success'"
                  variant="subtle"
                  :label="data!.conflict.matchCount ? `${data!.conflict.matchCount} reviewed` : 'Clear'"
                />
              </div>
            </template>
            <div v-if="data!.conflict" class="space-y-3">
              <p class="text-sm text-muted">
                Run when the matter opened, {{ dateTime.format(new Date(data!.conflict.at)) }}.
              </p>
              <ConflictResults :results="(data!.conflict.results as any)" />
              <p v-if="data!.conflict.notes" class="text-sm whitespace-pre-line">
                <span class="text-muted">Notes: </span>{{ data!.conflict.notes }}
              </p>
            </div>
            <p v-else class="text-sm text-muted">
              No conflict check is recorded for this matter.
            </p>
          </UCard>
        </div>

        <UCard class="h-fit" :ui="{ body: 'p-0 sm:p-0' }">
          <template #header>
            <div class="flex items-center justify-between gap-3">
              <h2 class="font-semibold">
                People
              </h2>
              <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-plus" label="Add" @click="openAddParty" />
            </div>
          </template>
          <ul class="divide-y divide-default">
            <li class="px-4 py-3">
              <NuxtLink :to="`/contacts/${data!.client.id}`" class="font-medium text-highlighted hover:underline">
                {{ data!.client.displayName }}
              </NuxtLink>
              <div class="text-sm text-muted">
                Client
              </div>
            </li>
            <li v-for="p in data!.parties" :key="p.contactId + p.role" class="px-4 py-3 flex items-start gap-2">
              <div class="flex-1 min-w-0">
                <NuxtLink :to="`/contacts/${p.contactId}`" class="font-medium text-highlighted hover:underline">
                  {{ p.displayName }}
                </NuxtLink>
                <div class="text-sm text-muted truncate">
                  {{ p.role }}<span v-if="p.email"> · {{ p.email }}</span>
                </div>
              </div>
              <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-x" :aria-label="`Remove ${p.displayName}`" @click="removeParty(p)" />
            </li>
          </ul>
        </UCard>
      </div>

      <UModal v-model:open="editing" title="Edit matter" :description="matter.number" :ui="{ content: 'sm:max-w-2xl' }">
        <template #body>
          <form class="space-y-4" @submit.prevent="saveEdit">
            <MatterFields v-model="form" :statuses="options?.statuses ?? []" :tags="options?.tags ?? []" />
            <div class="flex justify-end gap-2">
              <UButton color="neutral" variant="ghost" label="Cancel" @click="editing = false" />
              <UButton type="submit" label="Save changes" :loading="saving" />
            </div>
          </form>
        </template>
      </UModal>

      <UModal v-model:open="addingParty" title="Add a person to this matter" description="Choose a contact and their role.">
        <template #body>
          <form class="space-y-4" @submit.prevent="addParty">
            <UFormField label="Contact">
              <USelectMenu v-model="newParty.contactId" :items="contactItems" value-key="id" label-key="displayName" placeholder="Search your contacts" class="w-full" />
            </UFormField>
            <UFormField label="Role">
              <USelect v-model="newParty.role" :items="[...MATTER_ROLES]" class="w-full" />
            </UFormField>
            <div class="flex justify-end gap-2">
              <UButton color="neutral" variant="ghost" label="Cancel" @click="addingParty = false" />
              <UButton type="submit" label="Add" :disabled="!newParty.contactId" />
            </div>
          </form>
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
