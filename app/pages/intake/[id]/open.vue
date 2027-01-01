<script setup lang="ts">
import { formatCents } from '#shared/practice'
import { MATTER_ROLES, parseDollars } from '#shared/practice'
import type { MatterForm } from '~/components/MatterFields.vue'

definePageMeta({ area: 'practice' })

const route = useRoute()
const toast = useToast()
const [{ data, error }, { data: options }, { data: contactData }] = await Promise.all([
  useFetch(() => `/api/intakes/${route.params.id}`),
  useFetch('/api/practice/options'),
  useFetch<{ rows: { id: string, displayName: string }[] }>('/api/contacts', { query: { limit: 5000 } })
])
if (error.value) throw createError({ statusCode: 404, statusMessage: 'Prospect not found', fatal: true })
const d = computed(() => data.value!)
const intake = computed(() => d.value.intake)
const contacts = computed(() => (contactData.value?.rows ?? []).map(c => ({ label: c.displayName, value: c.id })))

const pkg = computed(() => options.value?.templates.find(t => t.id === intake.value.templateId))
const form = ref<MatterForm>({
  title: intake.value.title,
  statusId: options.value?.statuses.find(s => !s.isClosed)?.id ?? '',
  practiceArea: pkg.value?.practiceArea ?? undefined,
  description: [intake.value.description, intake.value.marks ? `Marks: ${intake.value.marks}` : null, intake.value.goodsServices ? `Goods and services: ${intake.value.goodsServices}` : null].filter(Boolean).join('\n\n'),
  clientReference: '',
  billingMode: intake.value.billingMode ?? pkg.value?.billingMode ?? 'hourly',
  hourlyRate: intake.value.hourlyRateCents == null ? '' : (intake.value.hourlyRateCents / 100).toFixed(2),
  flatFee: intake.value.flatFeeCents == null ? '' : (intake.value.flatFeeCents / 100).toFixed(2),
  openedOn: new Date().toLocaleDateString('en-CA'),
  tagIds: pkg.value?.tagIds ?? []
})

// Each name on the intake can join the matter as a new contact, or as one already on file.
const MATTER_ROLE_FOR: Record<string, string> = { 'Owner of a conflicting mark': 'Opposing party', 'Co-owner': 'Related party', 'Related company': 'Related party' }
const parties = ref(intake.value.otherParties.map(p => {
  const match = (contactData.value?.rows ?? []).find(c => c.displayName.toLowerCase() === p.name.toLowerCase())
  return {
    add: true,
    name: p.name,
    type: /\b(inc|llc|ltd|co|corp|company|gmbh|group)\b\.?/i.test(p.name) ? 'company' as const : 'person' as const,
    role: MATTER_ROLE_FOR[p.role] ?? ((MATTER_ROLES as readonly string[]).includes(p.role) ? p.role : 'Other'),
    contactId: match?.id as string | undefined
  }
}))

const unsigned = computed(() => !intake.value.letterSignedAt)
const saving = ref(false)
const problem = ref('')
async function save() {
  saving.value = true
  problem.value = ''
  try {
    const res = await $fetch<{ matter: { id: string, number: string } }>(`/api/intakes/${intake.value.id}/convert`, {
      method: 'POST',
      body: {
        title: form.value.title,
        statusId: form.value.statusId,
        practiceArea: form.value.practiceArea ?? null,
        description: form.value.description,
        clientReference: form.value.clientReference,
        billingMode: form.value.billingMode,
        hourlyRateCents: parseDollars(form.value.hourlyRate),
        flatFeeCents: parseDollars(form.value.flatFee),
        openedOn: form.value.openedOn,
        templateId: intake.value.templateId,
        tagIds: form.value.tagIds,
        parties: parties.value.filter(p => p.add).map(p => ({ name: p.name, type: p.type, role: p.role, contactId: p.contactId ?? null }))
      }
    })
    toast.add({ title: `${d.value.contact.displayName} is a client. Matter ${res.matter.number} opened.`, color: 'success' })
    await navigateTo(`/matters/${res.matter.id}`)
  }
  catch (e: any) {
    problem.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not open the client'
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar :title="`Open ${d.contact.displayName} as a client`">
        <template #leading>
          <UButton icon="i-lucide-arrow-left" color="neutral" variant="ghost" :to="`/intake/${intake.id}`" aria-label="Back to the prospect" />
        </template>
      </AppNavbar>
    </template>

    <template #body>
      <form class="max-w-3xl space-y-5" @submit.prevent="save">
        <p class="text-sm text-muted">
          Nothing changes until you press Open. The reviewed conflict check is filed with the new matter.
        </p>
        <UAlert
          v-if="data?.intake.retainerPaidCents && !data.intake.retainerTrustId"
          color="info"
          variant="subtle"
          icon="i-lucide-landmark"
          :title="`The ${formatCents(data.intake.retainerPaidCents)} retainer paid through Confido is recorded in trust on the new matter`"
          :description="data.intake.retainerPaidOn ? `Dated ${data.intake.retainerPaidOn}, when it was paid.` : undefined"
        />
        <UAlert v-if="unsigned" color="warning" variant="subtle" icon="i-lucide-file-signature" title="The engagement letter is not marked signed" description="You can still open the client, for example for a small job without a letter." />

        <UCard>
          <template #header>
            <h2 class="font-semibold">
              Client
            </h2>
          </template>
          <div class="text-sm space-y-1">
            <div><span class="font-medium">{{ d.contact.displayName }}</span> <span class="text-muted">({{ d.contact.type === 'company' ? 'company' : 'person' }}, already in your contacts)</span></div>
            <div v-if="d.person" class="text-muted">
              {{ d.person.displayName }} joins the matter as client contact.
            </div>
            <div class="text-muted">
              Status changes from Prospective client to Client.
            </div>
          </div>
        </UCard>

        <UCard>
          <template #header>
            <h2 class="font-semibold">
              Matter
            </h2>
          </template>
          <MatterFields v-model="form" :client-id="intake.contactId" :statuses="options?.statuses ?? []" :tags="options?.tags ?? []" />
        </UCard>

        <UCard v-if="parties.length">
          <template #header>
            <div>
              <h2 class="font-semibold">
                Other people from the intake
              </h2>
              <p class="text-sm text-muted">
                Ticked names join the matter. Each becomes a contact unless you pick one already on file.
              </p>
            </div>
          </template>
          <div class="space-y-3">
            <div v-for="(p, n) in parties" :key="n" class="flex flex-wrap items-center gap-2">
              <UCheckbox v-model="p.add" :label="p.name" class="w-56" />
              <USelect v-model="p.type" :items="[{ label: 'Company', value: 'company' }, { label: 'Person', value: 'person' }]" class="w-32" :disabled="!p.add || !!p.contactId" />
              <USelect v-model="p.role" :items="(MATTER_ROLES as readonly string[] as string[])" class="w-44" :disabled="!p.add" />
              <USelectMenu v-model="p.contactId" :items="contacts" value-key="value" placeholder="New contact" clear virtualize class="w-56" :disabled="!p.add" />
            </div>
          </div>
        </UCard>

        <UAlert v-if="problem" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="problem" />
        <div class="flex justify-end gap-2">
          <UButton color="neutral" variant="ghost" label="Back" :to="`/intake/${intake.id}`" />
          <UButton type="submit" icon="i-lucide-user-check" label="Open client and matter" :loading="saving" :disabled="!form.title.trim()" />
        </div>
      </form>
    </template>
  </UDashboardPanel>
</template>
