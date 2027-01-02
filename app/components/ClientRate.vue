<script setup lang="ts">
import { formatCents, parseDollars } from '#shared/practice'

/** A client's own hourly rate, used on their matters in place of the firm's standard one. */
const props = defineProps<{ clientId: string, clientName: string }>()
const toast = useToast()
const { data, refresh } = await useFetch('/api/rates', { query: { clientId: props.clientId }, key: `client-rate-${props.clientId}` })
const own = computed(() => data.value?.followed.from === 'client' ? data.value.followed.cents : null)

const editing = ref(false)
const amount = ref('')
const saving = ref(false)
const error = ref('')
function start() {
  amount.value = own.value == null ? '' : (own.value / 100).toFixed(2)
  error.value = ''
  editing.value = true
}
async function save(cents: number | null) {
  saving.value = true
  error.value = ''
  try {
    await $fetch('/api/rates/client', { method: 'PUT', body: { clientId: props.clientId, cents } })
    await refresh()
    editing.value = false
    toast.add({ title: cents == null ? `${props.clientName} now follows your standard rate` : 'Client rate saved', color: 'success' })
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not save the rate'
  }
  finally {
    saving.value = false
  }
}
function submit() {
  const cents = parseDollars(amount.value)
  if (cents == null) return void (error.value = 'Enter the rate as an amount')
  save(cents)
}
</script>

<template>
  <UCard v-if="data">
    <div class="flex flex-wrap items-center gap-3">
      <div class="flex-1 basis-52 min-w-0">
        <h2 class="font-semibold">
          Hourly rate
        </h2>
        <p class="text-sm text-muted">
          <template v-if="own != null">
            <span class="text-default tabular-nums">{{ formatCents(own) }}</span> for this client, in place of your standard rate.
          </template>
          <template v-else-if="data.standardCents != null">
            Your standard rate, <span class="text-default tabular-nums">{{ formatCents(data.standardCents) }}</span>.
          </template>
          <template v-else>
            No standard rate is set yet.
          </template>
          A matter with a rate of its own keeps it.
        </p>
      </div>
      <template v-if="!editing">
        <UButton v-if="own != null" color="neutral" variant="ghost" size="sm" label="Use standard rate" :loading="saving" @click="save(null)" />
        <UButton color="neutral" variant="outline" size="sm" icon="i-lucide-pencil" :label="own != null ? 'Edit' : 'Set a different rate'" @click="start" />
      </template>
    </div>
    <form v-if="editing" class="mt-3 flex items-center gap-2" @submit.prevent="submit">
      <UInput v-model="amount" inputmode="decimal" placeholder="0.00" class="w-36" autofocus aria-label="Hourly rate for this client">
        <template #leading>
          <span class="text-muted">$</span>
        </template>
      </UInput>
      <UButton type="submit" label="Save" :loading="saving" />
      <UButton color="neutral" variant="ghost" label="Cancel" @click="editing = false" />
    </form>
    <UAlert v-if="error" color="error" variant="subtle" :title="error" class="mt-3" />
  </UCard>
</template>
