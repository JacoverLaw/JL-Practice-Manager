<script setup lang="ts">
/**
 * Who a client's invoices, reminders and receipts are emailed to, or one
 * matter's, which then uses its own people in place of the client's.
 */
const props = defineProps<{ clientId?: string, matterId?: string }>()
const toast = useToast()

const query = computed(() => props.matterId ? { matterId: props.matterId } : { clientId: props.clientId })
const { data, refresh } = await useFetch('/api/invoice-recipients', { query, key: `invoice-recipients-${props.matterId ?? props.clientId}` })

interface Row { contactId: string | null, name: string | null, email: string | null, cc: boolean }
const editing = ref(false)
const draft = ref<Row[]>([])
const saving = ref(false)
const error = ref('')
const search = ref('')
/** Remounts the picker after each pick so it goes back to its placeholder. */
const pickerKey = ref(0)

const own = computed<Row[]>(() => data.value?.rows ?? [])
/** Shown with the people addressed first. */
const shown = computed(() => [...own.value].sort((a, b) => Number(a.cc) - Number(b.cc)))
const forMatter = computed(() => !!props.matterId)
/** A matter with no list of its own follows the client's. */
const followsClient = computed(() => forMatter.value && !own.value.length)

const SOURCE: Record<string, string> = {
  matter: "this matter's list",
  client: "the client's list",
  contact: "the client's email address"
}

function startEditing(copyClient = false) {
  draft.value = (copyClient ? data.value?.clientRows ?? [] : own.value).map(r => ({ ...r }))
  error.value = ''
  editing.value = true
}

const choices = computed(() => {
  const taken = new Set(draft.value.map(r => r.contactId).filter(Boolean))
  return (data.value?.candidates ?? [])
    .filter(c => !taken.has(c.contactId))
    .map(c => ({ id: c.contactId, label: c.name, description: [c.email, c.note].filter(Boolean).join(' · ') }))
})

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/
function pick(id: string | undefined) {
  const c = data.value?.candidates.find(x => x.contactId === id)
  if (c) draft.value.push({ contactId: c.contactId, name: c.name, email: c.email, cc: draft.value.some(r => !r.cc) })
  search.value = ''
  pickerKey.value++
}
function typed(text: string) {
  const email = text.trim().toLowerCase()
  if (!EMAIL.test(email)) {
    error.value = `"${text.trim()}" is not an email address.`
    return
  }
  if (!draft.value.some(r => !r.contactId && r.email === email)) draft.value.push({ contactId: null, name: null, email, cc: draft.value.some(r => !r.cc) })
  error.value = ''
  search.value = ''
  pickerKey.value++
}

async function save(rows: Row[]) {
  saving.value = true
  error.value = ''
  try {
    await $fetch('/api/invoice-recipients', {
      method: 'PUT',
      body: {
        ...query.value,
        recipients: rows.map(r => r.contactId ? { contactId: r.contactId, cc: r.cc } : { email: r.email, cc: r.cc })
      }
    })
    await refresh()
    editing.value = false
    toast.add({ title: rows.length ? 'Invoice recipients saved' : forMatter.value ? "This matter now uses the client's recipients" : 'Invoice recipients cleared', color: 'success' })
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save'
  }
  finally {
    saving.value = false
  }
}

const noAddress = computed(() => draft.value.filter(r => !r.email))
const nobodyAddressed = computed(() => draft.value.length > 0 && !draft.value.some(r => !r.cc && r.email))
</script>

<template>
  <UCard v-if="data">
    <template #header>
      <div class="flex flex-wrap items-center gap-3">
        <div class="flex-1 basis-52 min-w-0">
          <h2 class="font-semibold">
            Invoice recipients
          </h2>
          <p class="text-xs text-muted">
            {{ forMatter ? "Who gets this matter's invoices, reminders and receipts." : "Who gets invoices, reminders and receipts for this client's matters." }}
          </p>
        </div>
        <template v-if="!editing">
          <UButton v-if="followsClient" color="neutral" variant="outline" size="sm" icon="i-lucide-users" label="Use different people" @click="startEditing(true)" />
          <UButton v-else color="neutral" variant="outline" size="sm" icon="i-lucide-pencil" :label="own.length ? 'Edit' : 'Choose people'" @click="startEditing()" />
        </template>
      </div>
    </template>

    <div v-if="!editing" class="space-y-2 text-sm">
      <ul v-if="own.length" class="space-y-1.5">
        <li v-for="(r, i) in shown" :key="i" class="flex items-center gap-2">
          <UBadge :color="r.cc ? 'neutral' : 'primary'" variant="subtle" size="sm" :label="r.cc ? 'Cc' : 'To'" class="w-8 justify-center" />
          <span v-if="r.name" class="font-medium text-highlighted">{{ r.name }}</span>
          <span :class="r.email ? 'text-muted' : 'text-warning'">{{ r.email ?? 'no email address on file' }}</span>
        </li>
      </ul>
      <template v-else>
        <p v-if="data.effective.to.length" class="text-muted">
          <template v-if="followsClient && data.effective.source === 'client'">
            Uses the client's list:
          </template>
          <template v-else>
            Nobody chosen, so emails go to {{ SOURCE[data.effective.source] }}:
          </template>
          <span class="text-default">{{ data.effective.to.join(', ') }}</span>
          <template v-if="data.effective.cc.length">
            , Cc <span class="text-default">{{ data.effective.cc.join(', ') }}</span>
          </template>
        </p>
        <UAlert v-else color="warning" variant="subtle" icon="i-lucide-mail-warning" title="No email address yet" description="Choose who should get invoices. Until then you type an address each time." />
      </template>
      <p v-if="forMatter && own.length" class="text-xs text-muted">
        This matter uses these people in place of the client's list.
        <ULink class="text-primary" :class="saving ? 'pointer-events-none opacity-50' : ''" @click="save([])">
          Go back to the client's list
        </ULink>
      </p>
    </div>

    <div v-else class="space-y-3">
      <ul v-if="draft.length" class="divide-y divide-default rounded-lg border border-default">
        <li v-for="(r, i) in draft" :key="r.contactId ?? r.email ?? i" class="flex items-center gap-3 px-3 py-2 text-sm">
          <USelect
            :model-value="r.cc ? 'cc' : 'to'"
            :items="[{ label: 'To', value: 'to' }, { label: 'Cc', value: 'cc' }]"
            size="xs"
            class="w-20"
            :aria-label="`Send to ${r.name ?? r.email} as`"
            @update:model-value="v => r.cc = v === 'cc'"
          />
          <span class="flex-1 min-w-0 truncate">
            <span v-if="r.name" class="font-medium text-highlighted mr-2">{{ r.name }}</span>
            <span :class="r.email ? 'text-muted' : 'text-warning'">{{ r.email ?? 'no email address on file' }}</span>
          </span>
          <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-x" :aria-label="`Remove ${r.name ?? r.email}`" @click="draft.splice(i, 1)" />
        </li>
      </ul>

      <USelectMenu
        :key="pickerKey"
        v-model:search-term="search"
        :model-value="undefined"
        :items="choices"
        value-key="id"
        placeholder="Add a person, or type an email address"
        :search-input="{ placeholder: 'Name or email address' }"
        :filter-fields="['label', 'description']"
        create-item
        class="w-full"
        @update:model-value="pick"
        @create="typed"
      >
        <template #create-item-label="{ item }">
          <span class="flex items-center gap-1.5 text-primary">
            <UIcon name="i-lucide-at-sign" class="size-4 shrink-0" />
            <span class="truncate">Add the address "{{ item }}"</span>
          </span>
        </template>
        <template #empty>
          Type an email address to add it.
        </template>
      </USelectMenu>

      <UAlert v-if="nobodyAddressed" color="info" variant="subtle" title="Everyone here is on Cc, so they will all be addressed (To) instead." />
      <UAlert v-if="noAddress.length" color="warning" variant="subtle" :title="`${noAddress.map(r => r.name).join(', ')} has no email address, so will be left out until one is added to the contact.`" />
      <UAlert v-if="error" color="error" variant="subtle" :title="error" />

      <div class="flex items-center justify-end gap-2">
        <span v-if="!draft.length" class="mr-auto text-xs text-muted">
          {{ forMatter ? "With nobody here, the matter goes back to the client's list." : "With nobody here, emails go to the client's own address." }}
        </span>
        <UButton color="neutral" variant="ghost" label="Cancel" :disabled="saving" @click="editing = false" />
        <UButton label="Save" :loading="saving" @click="save(draft)" />
      </div>
    </div>
  </UCard>
</template>
