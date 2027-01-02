<script setup lang="ts">
import { driveFolderUrl } from '#shared/drive'
import { matterLabel } from '#shared/practice'
import { canAccess } from '#shared/roles'
import { CLIENT_STATUSES, INTAKE_STAGES } from '#shared/intake'
definePageMeta({ area: 'practice' })

const route = useRoute()
const toast = useToast()
const { data, refresh, error } = await useFetch(() => `/api/contacts/${route.params.id}`)
if (error.value) throw createError({ statusCode: 404, statusMessage: 'Contact not found', fatal: true })

const contact = computed(() => data.value!.contact)
const editing = ref(false)
const { user } = useUserSession()
const canBills = computed(() => !!user.value?.role && canAccess(user.value.role, 'accounting'))
const canBilling = computed(() => !!user.value?.role && canAccess(user.value.role, 'billing'))
const isClient = computed(() => data.value!.matters.some(m => m.role === 'Client'))


// Tasks and notes for this client's matters, read from Notion once the page is up.
const { data: notion, status: notionStatus } = useFetch(() => `/api/contacts/${route.params.id}/notion`, { lazy: true, server: false })
const notionMatters = computed(() => (notion.value?.matters ?? []).filter(m => m.state === 'ok'))
const notionTasks = computed(() => notionMatters.value.reduce((n, m) => n + m.tasks.length, 0))
const notionProblem = computed(() => notionMatters.value.find(m => m.problem)?.problem ?? null)
const several = computed(() => notionMatters.value.length > 1)

async function onSaved() {
  editing.value = false
  await refresh()
  toast.add({ title: 'Contact saved', color: 'success' })
}

async function setArchived(archived: boolean) {
  await $fetch(`/api/contacts/${contact.value.id}`, { method: 'PATCH', body: { archived } })
  await refresh()
  toast.add({ title: archived ? 'Contact archived' : 'Contact restored', color: 'success' })
}
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar :title="contact.displayName" :parent="{ label: 'Contacts', to: '/contacts' }">
        <template #trailing>
          <UBadge v-if="data!.clientStatus" :color="CLIENT_STATUSES[data!.clientStatus].color" variant="subtle" :label="CLIENT_STATUSES[data!.clientStatus].label" />
          <UBadge v-if="contact.archived" color="neutral" variant="subtle" label="Archived" />
        </template>
        <template #detail>
          <a v-if="contact.email" :href="`mailto:${contact.email}`" class="wrap-anywhere hover:underline">{{ contact.email }}</a>
          <a v-if="contact.phone" :href="`tel:${contact.phone}`" class="hover:underline">{{ contact.phone }}</a>
        </template>
        <template #right>
          <UButton v-if="contact.driveFolderId" color="neutral" variant="outline" icon="i-lucide-folder-open" label="Drive" trailing-icon="i-lucide-external-link" :to="driveFolderUrl(contact.driveFolderId)" target="_blank" title="Open this client's folder in Google Drive" />
          <UButton
            color="neutral"
            variant="ghost"
            :label="contact.archived ? 'Restore' : 'Archive'"
            :icon="contact.archived ? 'i-lucide-archive-restore' : 'i-lucide-archive'"
            @click="setArchived(!contact.archived)"
          />
          <UButton color="neutral" variant="outline" icon="i-lucide-pencil" label="Edit" @click="editing = true" />
          <UButton icon="i-lucide-plus" label="New matter" :to="{ path: '/matters/new', query: { client: contact.id } }" />
        </template>
      </AppNavbar>
    </template>

    <template #body>
      <div class="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div class="min-w-0 space-y-6">
          <UCard :ui="{ body: 'p-0 sm:p-0' }">
            <template #header>
              <h2 class="font-semibold">
                Matters
              </h2>
            </template>
            <ul v-if="data!.matters.length" class="divide-y divide-default">
              <li v-for="m in data!.matters" :key="m.id + m.role">
                <NuxtLink :to="`/matters/${m.id}`" class="flex items-center gap-3 px-4 py-3 hover:bg-elevated/50">
                  <span class="text-sm text-muted tabular-nums shrink-0 hidden sm:inline">{{ m.number }}</span>
                  <span class="flex-1 min-w-0 font-medium text-highlighted">{{ m.role === 'Client' ? m.title : matterLabel(m) }}</span>
                  <UBadge color="neutral" variant="outline" :label="m.role" />
                  <UBadge :color="(m.statusColor as any)" variant="subtle" :label="m.status" />
                </NuxtLink>
              </li>
            </ul>
            <p v-else class="px-4 py-6 text-muted text-sm">
              Not tied to any matters yet.
            </p>
          </UCard>

          <VendorBills v-if="canBills" :vendor-id="contact.id" :is-vendor="contact.isVendor" />

          <UCard v-if="data!.intakes.length" :ui="{ body: 'p-0 sm:p-0' }">
            <template #header>
              <h2 class="font-semibold">
                Intake
              </h2>
            </template>
            <ul class="divide-y divide-default">
              <li v-for="i in data!.intakes" :key="i.id">
                <NuxtLink :to="`/intake/${i.id}`" class="flex items-center gap-3 px-4 py-3 hover:bg-elevated/50">
                  <span class="flex-1 truncate font-medium text-highlighted">{{ i.title }}</span>
                  <span v-if="i.closedReason" class="text-sm text-muted truncate max-w-48">{{ i.closedReason }}</span>
                  <UBadge :color="i.stage === 'converted' ? 'success' : 'neutral'" variant="subtle" :label="INTAKE_STAGES[i.stage].label" />
                </NuxtLink>
              </li>
            </ul>
          </UCard>

          <template v-if="notionStatus === 'pending' && data!.matters.some(m => m.role === 'Client')">
            <p class="text-sm text-muted">
              Reading Notion…
            </p>
          </template>
          <template v-else-if="notionMatters.length">
            <UAlert v-if="notionProblem" color="warning" variant="subtle" icon="i-lucide-triangle-alert" :title="notionProblem" />
            <UCard>
              <template #header>
                <h2 class="font-semibold">
                  Open tasks
                  <span v-if="notionTasks" class="ml-1 text-muted font-normal tabular-nums">{{ notionTasks }}</span>
                </h2>
              </template>
              <p v-if="!notionTasks" class="text-sm text-muted">
                No open tasks.
              </p>
              <div v-else class="space-y-4">
                <template v-for="m in notionMatters" :key="m.matterId">
                  <div v-if="m.tasks.length">
                    <NuxtLink v-if="several" :to="`/matters/${m.matterId}?tab=tasks`" class="text-sm font-medium text-muted hover:text-default">{{ m.notionName || m.matterTitle }}</NuxtLink>
                    <NotionTasks :tasks="m.tasks" />
                  </div>
                </template>
              </div>
            </UCard>

            <UCard>
              <template #header>
                <h2 class="font-semibold">
                  Notes
                </h2>
              </template>
              <div class="space-y-4">
                <template v-for="m in notionMatters" :key="m.matterId">
                  <div v-if="m.pageUrl">
                    <div class="flex items-center justify-between gap-2">
                      <NuxtLink v-if="several" :to="`/matters/${m.matterId}?tab=notes`" class="text-sm font-medium text-muted hover:text-default">{{ m.notionName || m.matterTitle }}</NuxtLink>
                      <span v-else />
                      <UButton color="neutral" variant="ghost" size="xs" label="Open in Notion" trailing-icon="i-lucide-external-link" :to="m.pageUrl" target="_blank" />
                    </div>
                    <NotionNotes :notes="m.notes" compact @all="navigateTo(`/matters/${m.matterId}?tab=notes`)" />
                  </div>
                </template>
                <p v-if="!notionMatters.some(m => m.pageUrl)" class="text-sm text-muted">
                  None of this client's matters has a Client Hub page yet.
                </p>
              </div>
            </UCard>
          </template>

          <UCard v-if="contact.type === 'company'" :ui="{ body: 'p-0 sm:p-0' }">
            <template #header>
              <h2 class="font-semibold">
                People
              </h2>
            </template>
            <ul v-if="data!.people.length" class="divide-y divide-default">
              <li v-for="p in data!.people" :key="p.id">
                <NuxtLink :to="`/contacts/${p.id}`" class="flex items-center gap-3 px-4 py-3 hover:bg-elevated/50">
                  <UIcon name="i-lucide-user" class="size-4 text-muted" />
                  <span class="font-medium text-highlighted">{{ p.displayName }}</span>
                  <span class="text-muted">{{ p.jobTitle }}</span>
                  <span class="ml-auto text-sm text-muted">{{ p.email }}</span>
                </NuxtLink>
              </li>
            </ul>
            <p v-else class="px-4 py-6 text-muted text-sm">
              No people are linked to this company. Set the company on a person to list them here.
            </p>
          </UCard>
        </div>

        <div class="min-w-0 space-y-6">
          <UCard>
            <template #header>
              <h2 class="font-semibold">
                Details
              </h2>
            </template>
            <dl class="space-y-3 text-sm">
              <div>
                <dt class="text-muted">
                  Type
                </dt>
                <dd>
                  {{ contact.type === 'company' ? 'Company' : 'Person' }}
                  <UBadge v-if="contact.isVendor" color="neutral" variant="subtle" size="sm" label="Vendor" class="ml-1" />
                </dd>
              </div>
              <div v-if="data!.company">
                <dt class="text-muted">
                  Company
                </dt>
                <dd>
                  <ULink :to="`/contacts/${data!.company.id}`" class="text-primary">
                    {{ data!.company.displayName }}
                  </ULink>
                  <span v-if="contact.jobTitle" class="text-muted"> · {{ contact.jobTitle }}</span>
                </dd>
              </div>
              <div v-if="contact.email">
                <dt class="text-muted">
                  Email
                </dt>
                <dd>
                  <a :href="`mailto:${contact.email}`" class="text-primary">{{ contact.email }}</a>
                </dd>
              </div>
              <div v-if="contact.phone">
                <dt class="text-muted">
                  Phone
                </dt>
                <dd>{{ contact.phone }}</dd>
              </div>
              <div v-if="contact.address">
                <dt class="text-muted">
                  Address
                </dt>
                <dd class="whitespace-pre-line">
                  {{ contact.address }}
                </dd>
              </div>
              <div v-if="contact.notes">
                <dt class="text-muted">
                  Notes
                </dt>
                <dd class="whitespace-pre-line">
                  {{ contact.notes }}
                </dd>
              </div>
            </dl>
          </UCard>

          <ClientRate v-if="canBilling && isClient" :client-id="contact.id" :client-name="contact.displayName" />

          <InvoiceRecipients v-if="canBilling && isClient" :client-id="contact.id" />
        </div>
      </div>

      <UModal v-model:open="editing" title="Edit contact" :description="contact.displayName">
        <template #body>
          <ContactForm :contact="contact" @saved="onSaved" @cancel="editing = false" />
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
