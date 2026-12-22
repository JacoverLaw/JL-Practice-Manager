<script setup lang="ts">
import { ACTIVITY_CODES, EXPENSE_CODES, LEDES_FORMATS, TASK_CODES, ledesRows, type LedesInvoice } from '#shared/ledes'
import { formatCents } from '#shared/practice'
import { formatHours } from '#shared/time'

/** Chooses billing codes for an invoice, checks it the way a portal would, and downloads its LEDES file. */
const props = defineProps<{ invoiceId: string }>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ saved: [] }>()

const toast = useToast()
const inv = ref<LedesInvoice | null>(null)
const busy = ref<'save' | 'download' | null>(null)
const error = ref('')

watch(open, async (isOpen) => {
  if (!isOpen) return
  inv.value = null
  error.value = ''
  allTask.value = null
  allActivity.value = null
  try {
    inv.value = await $fetch<LedesInvoice>(`/api/invoices/${props.invoiceId}/ledes`)
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not open the invoice'
  }
})

const hasFlat = computed(() => !!inv.value?.lines.some(l => l.kind === 'flat_fee'))
const isFee = (l: LedesInvoice['lines'][number]) => l.kind === 'time' || (l.kind === 'flat_fee' && inv.value?.client.flatFeeAs === 'F')
const feeLines = computed(() => inv.value?.lines.filter(isFee) ?? [])
// Checked as codes are chosen, by the same code that writes the file.
const problems = computed(() => inv.value ? ledesRows(inv.value).problems : [])
const errors = computed(() => problems.value.filter(p => p.level === 'error'))
const warnings = computed(() => problems.value.filter(p => p.level === 'warning'))

const allTask = ref<string | null>(null)
const allActivity = ref<string | null>(null)
watch(allTask, v => v && feeLines.value.forEach(l => l.taskCode = v))
watch(allActivity, v => v && feeLines.value.forEach(l => l.activityCode = v))

async function save(download: boolean) {
  const i = inv.value!
  busy.value = download ? 'download' : 'save'
  error.value = ''
  try {
    await $fetch(`/api/invoices/${props.invoiceId}/ledes`, {
      method: 'PUT',
      body: { client: i.client, clientMatterId: i.clientMatterId, lines: i.lines.map(l => ({ id: l.id, taskCode: l.taskCode, activityCode: l.activityCode, expenseCode: l.expenseCode })) }
    })
    emit('saved')
    if (download) {
      const file = await downloadLedes([props.invoiceId])
      toast.add({ title: `Downloaded ${file.filename}`, color: 'success' })
    }
    else {
      toast.add({ title: 'E-billing details saved', color: 'success' })
    }
    open.value = false
  }
  catch (e: any) {
    error.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'That did not work'
  }
  finally {
    busy.value = null
  }
}

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
const date = (d: string | null) => d ? day.format(new Date(`${d}T00:00:00Z`)) : ''
const FLAT = [{ label: 'Invoice-level fee (IF)', value: 'IF' }, { label: 'Fee line, one unit (F)', value: 'F' }]
</script>

<template>
  <UModal v-model:open="open" title="LEDES file" description="For uploading to the client's billing portal. Codes and details are kept for next time and never change the invoice's amounts." :ui="{ content: 'sm:max-w-5xl' }">
    <template #body>
      <UAlert v-if="error" color="error" variant="subtle" :title="error" class="mb-4" />
      <div v-if="inv" class="space-y-5">
        <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <UFormField label="Format" :help="LEDES_FORMATS.find(f => f.value === inv!.client.format)?.hint">
            <USelect v-model="inv.client.format" :items="LEDES_FORMATS.map(f => ({ label: f.label, value: f.value }))" class="w-full" />
          </UFormField>
          <UFormField label="Client ID" help="Your code for this client.">
            <UInput v-model="inv.client.clientId" maxlength="20" class="w-full" />
          </UFormField>
          <UFormField label="Client's matter ID" help="The number the client gave you. Kept as the matter's client reference.">
            <UInput v-model="inv.clientMatterId" maxlength="100" class="w-full" />
          </UFormField>
          <UFormField v-if="hasFlat" label="Flat fee written as" help="Use the other one if the portal rejects it.">
            <USelect v-model="inv.client.flatFeeAs" :items="FLAT" class="w-full" />
          </UFormField>
          <UFormField v-if="inv.client.format === '1998BI'" label="Client tax ID" help="Only if the client asks for it.">
            <UInput v-model="inv.client.clientTaxId" maxlength="20" class="w-full" />
          </UFormField>
        </div>

        <div class="rounded-lg border border-default overflow-x-auto">
          <table class="w-full text-sm">
            <thead class="bg-elevated/50 text-muted text-left">
              <tr>
                <th class="px-3 py-2 font-medium w-20">
                  Date
                </th>
                <th class="px-3 py-2 font-medium">
                  Line
                </th>
                <th class="px-3 py-2 font-medium text-right w-28">
                  Amount
                </th>
                <th class="px-3 py-2 font-medium w-36">
                  Task or expense
                </th>
                <th class="px-3 py-2 font-medium w-32">
                  Activity
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-if="feeLines.length > 1" class="bg-elevated/25">
                <td />
                <td class="px-3 py-2 text-muted" colspan="2">
                  Use on all {{ feeLines.length }} fee lines
                </td>
                <td class="px-3 py-1.5">
                  <LedesCode v-model="allTask" :items="TASK_CODES" placeholder="Task for all" />
                </td>
                <td class="px-3 py-1.5">
                  <LedesCode v-model="allActivity" :items="ACTIVITY_CODES" placeholder="Activity for all" />
                </td>
              </tr>
              <tr v-for="l in inv.lines" :key="l.id" class="align-top">
                <td class="px-3 py-2 text-muted whitespace-nowrap">
                  {{ date(l.date) }}
                </td>
                <td class="px-3 py-2">
                  <span class="line-clamp-2">{{ l.description || 'No description' }}</span>
                  <span v-if="l.kind === 'time' && l.minutes" class="text-xs text-muted">{{ formatHours(l.minutes) }} h<template v-if="l.timekeeper"> · {{ l.timekeeper.id }}</template></span>
                </td>
                <td class="px-3 py-2 text-right tabular-nums">
                  {{ formatCents(l.amountCents) }}
                </td>
                <template v-if="isFee(l)">
                  <td class="px-3 py-1.5">
                    <LedesCode v-model="l.taskCode" :items="TASK_CODES" placeholder="Task" />
                  </td>
                  <td class="px-3 py-1.5">
                    <LedesCode v-model="l.activityCode" :items="ACTIVITY_CODES" placeholder="Activity" />
                  </td>
                </template>
                <td v-else-if="l.kind === 'expense'" class="px-3 py-1.5">
                  <LedesCode v-model="l.expenseCode" :items="EXPENSE_CODES" placeholder="Expense" />
                </td>
                <td v-else class="px-3 py-2 text-muted" colspan="2">
                  No code needed
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <UAlert v-if="errors.length" color="error" variant="subtle" icon="i-lucide-circle-x" title="Needed before a file can be made">
          <template #description>
            <ul class="list-disc pl-4 space-y-0.5">
              <li v-for="p in errors" :key="p.message">
                {{ p.message }}
              </li>
            </ul>
            <ULink v-if="!inv.firm.id" to="/settings/invoices#e-billing" class="underline">Open Invoice settings</ULink>
          </template>
        </UAlert>
        <UAlert v-if="warnings.length" color="warning" variant="subtle" icon="i-lucide-triangle-alert" title="Check these against what the client asks for">
          <template #description>
            <ul class="list-disc pl-4 space-y-0.5">
              <li v-for="p in warnings" :key="p.message">
                {{ p.message }}
              </li>
            </ul>
          </template>
        </UAlert>
      </div>
      <p v-else-if="!error" class="text-muted text-sm py-8 text-center">
        Loading…
      </p>
    </template>
    <template #footer>
      <div class="flex justify-end gap-2 w-full">
        <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
        <UButton color="neutral" variant="outline" label="Save" :disabled="!inv" :loading="busy === 'save'" @click="save(false)" />
        <UButton icon="i-lucide-download" label="Save and download" :disabled="!inv || !!errors.length" :loading="busy === 'download'" @click="save(true)" />
      </div>
    </template>
  </UModal>
</template>
