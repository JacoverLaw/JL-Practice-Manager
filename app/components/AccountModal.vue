<script setup lang="ts">
import { ACCOUNT_TYPES, type AccountType } from '#shared/accounting'
import { parseAccountText } from '#shared/pickers'

/** Add an account to the chart, or rename, renumber or archive one. */
export interface AccountRow { id: string, code: string, name: string, type: AccountType, systemKey: string | null, archived: boolean }
const props = defineProps<{
  account?: AccountRow | null
  /** Text typed in a picker, such as "6810 Software", to start a new account with. */
  defaultText?: string
  /** The type a new account starts as. */
  defaultType?: AccountType
}>()
const open = defineModel<boolean>('open', { default: false })
/** Hands back the account as saved (a new one's id included). */
const emit = defineEmits<{ saved: [account: AccountRow] }>()

const form = reactive({ code: '', name: '', type: 'expense' as AccountType })
const busy = ref(false)
const error = ref('')
watch(open, (on) => {
  if (!on) return
  error.value = ''
  Object.assign(form, props.account
    ? { code: props.account.code, name: props.account.name, type: props.account.type }
    : { ...parseAccountText(props.defaultText ?? ''), type: props.defaultType ?? 'expense' })
}, { immediate: true })

async function send(body: Record<string, unknown>) {
  busy.value = true
  error.value = ''
  try {
    const row = props.account
      ? await $fetch<AccountRow>(`/api/accounting/accounts/${props.account.id}`, { method: 'PATCH', body })
      : await $fetch<AccountRow>('/api/accounting/accounts', { method: 'POST', body })
    open.value = false
    emit('saved', row)
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not save the account'
  }
  finally {
    busy.value = false
  }
}
const save = () => send(props.account ? { code: form.code, name: form.name } : { ...form })
</script>

<template>
  <UModal v-model:open="open" :title="account ? 'Edit account' : 'Add an account'">
    <template #body>
      <form class="space-y-4" @submit.prevent="save">
        <div class="grid grid-cols-3 gap-3">
          <UFormField label="Number">
            <UInput v-model="form.code" inputmode="numeric" placeholder="6800" class="w-full" />
          </UFormField>
          <UFormField label="Name" class="col-span-2">
            <UInput v-model="form.name" class="w-full" />
          </UFormField>
        </div>
        <UFormField label="Type" :hint="account ? 'Fixed once the account exists' : undefined">
          <USelect v-model="form.type" :items="[...ACCOUNT_TYPES]" :disabled="!!account" class="w-full" />
        </UFormField>
        <p v-if="account?.systemKey" class="text-sm text-muted">
          The app posts to this account by itself, so it can be renamed and renumbered but not archived.
        </p>
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <div class="flex items-center gap-2">
          <UButton
            v-if="account && !account.systemKey"
            color="neutral"
            variant="ghost"
            :icon="account.archived ? 'i-lucide-archive-restore' : 'i-lucide-archive'"
            :label="account.archived ? 'Restore' : 'Archive'"
            :disabled="busy"
            @click="send({ archived: !account.archived })"
          />
          <span class="flex-1" />
          <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
          <UButton type="submit" :label="account ? 'Save' : 'Add account'" :loading="busy" />
        </div>
      </form>
    </template>
  </UModal>
</template>
