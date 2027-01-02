<script setup lang="ts">
import { PRACTICE_AREAS, formatCents, parseDollars } from '#shared/practice'

definePageMeta({ area: 'practice' })

interface Template {
  id: string
  name: string
  titleHint: string | null
  practiceArea: string | null
  description: string | null
  billingMode: 'hourly' | 'flat_fee' | 'mixed'
  hourlyRateCents: number | null
  flatFeeCents: number | null
  tagIds: string[]
  archived: boolean
  matterCount: number
}

const toast = useToast()
const { data, refresh } = await useFetch<{ rows: Template[] }>('/api/matter-templates')
const { data: options, refresh: refreshOptions } = await useFetch('/api/practice/options')

const BILLING = [
  { label: 'Flat fee', value: 'flat_fee' },
  { label: 'Hourly', value: 'hourly' },
  { label: 'Mixed', value: 'mixed' }
]
const blank = () => ({ name: '', titleHint: '', practiceArea: undefined as string | undefined, description: '', billingMode: 'flat_fee' as Template['billingMode'], flatFee: '', hourlyRate: '', tagIds: [] as string[] })
const editing = ref<Template | 'new' | null>(null)
const open = computed({ get: () => !!editing.value, set: (v) => { if (!v) editing.value = null } })
const form = ref(blank())
const busy = ref(false)
const error = ref('')

function start(t: Template | 'new') {
  error.value = ''
  form.value = t === 'new'
    ? blank()
    : {
        name: t.name,
        titleHint: t.titleHint ?? '',
        practiceArea: t.practiceArea ?? undefined,
        description: t.description ?? '',
        billingMode: t.billingMode,
        flatFee: t.flatFeeCents == null ? '' : (t.flatFeeCents / 100).toFixed(2),
        hourlyRate: t.hourlyRateCents == null ? '' : (t.hourlyRateCents / 100).toFixed(2),
        tagIds: [...t.tagIds]
      }
  editing.value = t
}

async function save() {
  busy.value = true
  error.value = ''
  const f = form.value
  const template = {
    name: f.name,
    titleHint: f.titleHint,
    practiceArea: f.practiceArea ?? null,
    description: f.description,
    billingMode: f.billingMode,
    flatFeeCents: parseDollars(f.flatFee),
    hourlyRateCents: parseDollars(f.hourlyRate),
    tagIds: f.tagIds
  }
  try {
    if (editing.value === 'new') await $fetch('/api/matter-templates', { method: 'POST', body: template })
    else await $fetch(`/api/matter-templates/${editing.value!.id}`, { method: 'PATCH', body: { template } })
    editing.value = null
    await Promise.all([refresh(), refreshOptions()])
    toast.add({ title: 'Package saved', color: 'success' })
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save the package'
  }
  finally {
    busy.value = false
  }
}

async function setArchived(t: Template, archived: boolean) {
  await $fetch(`/api/matter-templates/${t.id}`, { method: 'PATCH', body: { archived } })
  await refresh()
  toast.add({ title: archived ? 'Package archived' : 'Package restored', color: 'success' })
}

const price = (t: Template) => [
  t.flatFeeCents != null ? `${formatCents(t.flatFeeCents)} flat` : null,
  t.hourlyRateCents != null ? `${formatCents(t.hourlyRateCents)} per hour` : null
].filter(Boolean).join(' + ') || 'No fee set'
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Packages">
        <template #right>
          <UButton icon="i-lucide-plus" label="New package" @click="start('new')" />
        </template>
      </AppNavbar>
    </template>
    <template #body>
      <p class="text-sm text-muted max-w-2xl">
        Standard pieces of work with a set fee. Choose one when opening a matter and its details and billing are filled in for you. Changing a package never changes matters already opened from it.
      </p>

      <div v-if="data?.rows.length" class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <UCard v-for="t in data.rows" :key="t.id" :class="t.archived ? 'opacity-60' : ''">
          <div class="flex items-start gap-2">
            <div class="flex-1 min-w-0">
              <h2 class="font-semibold wrap-anywhere">
                {{ t.name }}
              </h2>
              <p class="text-2xl font-semibold text-highlighted">
                {{ price(t) }}
              </p>
            </div>
            <UBadge v-if="t.archived" color="neutral" variant="subtle" label="Archived" />
          </div>
          <p v-if="t.practiceArea" class="text-sm text-muted mt-1">
            {{ t.practiceArea }}
          </p>
          <p v-if="t.description" class="text-sm mt-2 line-clamp-3 whitespace-pre-line">
            {{ t.description }}
          </p>
          <div class="flex items-center gap-2 mt-4">
            <span class="text-sm text-muted flex-1">Used on {{ t.matterCount }} {{ t.matterCount === 1 ? 'matter' : 'matters' }}</span>
            <UButton color="neutral" variant="ghost" size="xs" :label="t.archived ? 'Restore' : 'Archive'" @click="setArchived(t, !t.archived)" />
            <UButton color="neutral" variant="outline" size="xs" icon="i-lucide-pencil" label="Edit" @click="start(t)" />
          </div>
        </UCard>
      </div>
      <div v-else class="rounded-lg border border-default px-4 py-14 text-center">
        <UIcon name="i-lucide-package" class="size-6 text-dimmed" />
        <p class="mt-2 font-medium">
          No packages yet
        </p>
        <p class="text-sm text-muted">
          Add one for each standard service, such as a one-class trademark application.
        </p>
        <UButton class="mt-4" color="neutral" variant="outline" icon="i-lucide-plus" label="New package" @click="start('new')" />
      </div>

      <UModal v-model:open="open" :title="editing === 'new' ? 'New package' : 'Edit package'" description="A standard piece of work and what it costs." :ui="{ content: 'sm:max-w-2xl' }">
        <template #body>
          <form class="space-y-4" @submit.prevent="save">
            <UFormField label="Package name" required>
              <UInput v-model="form.name" placeholder="e.g. Trademark application, one class" class="w-full" autofocus />
            </UFormField>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <UFormField label="Billing">
                <USelect v-model="form.billingMode" :items="BILLING" class="w-full" />
              </UFormField>
              <UFormField v-if="form.billingMode !== 'hourly'" label="Flat fee">
                <UInput v-model="form.flatFee" inputmode="decimal" placeholder="0.00" class="w-full">
                  <template #leading>
                    <span class="text-muted">$</span>
                  </template>
                </UInput>
              </UFormField>
              <UFormField v-if="form.billingMode !== 'flat_fee'" label="Hourly rate" help="Leave blank to follow the client's rate or your standard rate.">
                <UInput v-model="form.hourlyRate" inputmode="decimal" placeholder="Standard rate" class="w-full">
                  <template #leading>
                    <span class="text-muted">$</span>
                  </template>
                </UInput>
              </UFormField>
            </div>
            <div class="grid sm:grid-cols-2 gap-3">
              <UFormField label="Practice area">
                <USelectMenu v-model="form.practiceArea" :items="(PRACTICE_AREAS as readonly string[] as string[])" placeholder="Choose" clear class="w-full" />
              </UFormField>
              <UFormField label="Tags">
                <TagPicker v-model="form.tagIds" :tags="options?.tags ?? []" />
              </UFormField>
            </div>
            <UFormField label="Suggested matter title" hint="Optional">
              <UInput v-model="form.titleHint" placeholder="e.g. [MARK] word mark application" class="w-full" />
            </UFormField>
            <UFormField label="Scope of work" hint="Copied to the matter description">
              <UTextarea v-model="form.description" :rows="3" autoresize class="w-full" />
            </UFormField>

            <UAlert v-if="error" color="error" variant="subtle" :title="error" />
            <div class="flex justify-end gap-2">
              <UButton color="neutral" variant="ghost" label="Cancel" @click="editing = null" />
              <UButton type="submit" label="Save package" :loading="busy" />
            </div>
          </form>
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
