<script setup lang="ts">
import { matterLabel } from '#shared/practice'
import { canAccess } from '#shared/roles'
definePageMeta({ area: 'practice' })

const route = useRoute()
const toast = useToast()
const { data, refresh, error } = await useFetch(() => `/api/contacts/${route.params.id}`)
if (error.value) throw createError({ statusCode: 404, statusMessage: 'Contact not found', fatal: true })

const contact = computed(() => data.value!.contact)
const editing = ref(false)
const { user } = useUserSession()
const canBills = computed(() => !!user.value?.role && canAccess(user.value.role, 'accounting'))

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
      <UDashboardNavbar :title="contact.displayName">
        <template #leading>
          <UButton icon="i-lucide-arrow-left" color="neutral" variant="ghost" to="/contacts" aria-label="Back to contacts" />
        </template>
        <template #trailing>
          <UBadge v-if="contact.archived" color="neutral" variant="subtle" label="Archived" />
        </template>
        <template #right>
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
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="grid gap-6 lg:grid-cols-3">
        <UCard class="lg:col-span-1 h-fit">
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

        <div class="lg:col-span-2 space-y-6">
          <VendorBills v-if="canBills" :vendor-id="contact.id" :is-vendor="contact.isVendor" />

          <UCard :ui="{ body: 'p-0 sm:p-0' }">
            <template #header>
              <h2 class="font-semibold">
                Matters
              </h2>
            </template>
            <ul v-if="data!.matters.length" class="divide-y divide-default">
              <li v-for="m in data!.matters" :key="m.id + m.role">
                <NuxtLink :to="`/matters/${m.id}`" class="flex items-center gap-3 px-4 py-3 hover:bg-elevated/50">
                  <span class="font-mono text-sm text-muted w-10 shrink-0">#{{ m.number }}</span>
                  <span class="flex-1 truncate font-medium text-highlighted">{{ m.role === 'Client' ? m.title : matterLabel(m) }}</span>
                  <UBadge color="neutral" variant="outline" :label="m.role" />
                  <UBadge :color="(m.statusColor as any)" variant="subtle" :label="m.status" />
                </NuxtLink>
              </li>
            </ul>
            <p v-else class="px-4 py-6 text-muted text-sm">
              Not tied to any matters yet.
            </p>
          </UCard>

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
      </div>

      <UModal v-model:open="editing" title="Edit contact" :description="contact.displayName">
        <template #body>
          <ContactForm :contact="contact" @saved="onSaved" @cancel="editing = false" />
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
