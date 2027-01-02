<script setup lang="ts">
import { watchDebounced } from '@vueuse/core'
import { CLASSIFICATIONS } from '#shared/ledes'
import { InvoiceSettings, LOGO_MAX_BYTES, LOGO_TYPES } from '#shared/invoiceSettings'

definePageMeta({ area: 'settings' })

const toast = useToast()
const MATTER_SHOWS = [{ label: 'number', value: 'number' }, { label: 'name', value: 'name' }]
const { data, refresh } = await useFetch('/api/settings/invoice')

/** A working copy; nothing changes for real invoices until Save. */
const form = reactive<InvoiceSettings>(structuredClone(toRaw(data.value!.settings)))
// Everyone is listed from the start, with initials for anyone not set up yet.
const listKeepers = () => form.ledes.timekeepers = data.value!.timekeepers.map(({ name: _name, ...t }) => t)
listKeepers()
const keeperName = (userId: string) => data.value!.timekeepers.find(t => t.userId === userId)?.name
const nextNumber = ref(String(data.value!.nextNumber))
const hasLogo = ref(data.value!.hasLogo)
const saved = ref(JSON.stringify(form))
const dirty = computed(() => JSON.stringify(form) !== saved.value || nextNumber.value !== String(data.value!.nextNumber))

const busy = ref(false)
const error = ref('')
const firstIssue = (e: any, fallback: string) => e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || fallback

async function save() {
  const next = Number(nextNumber.value)
  if (!Number.isInteger(next) || next < 1) {
    error.value = 'Enter the next invoice number as a whole number.'
    return
  }
  busy.value = true
  error.value = ''
  try {
    await $fetch('/api/settings/invoice', { method: 'PUT', body: { settings: form, nextNumber: next } })
    await refresh()
    Object.assign(form, structuredClone(toRaw(data.value!.settings)))
    listKeepers()
    nextNumber.value = String(data.value!.nextNumber)
    saved.value = JSON.stringify(form)
    toast.add({ title: 'Invoice settings saved', color: 'success' })
  }
  catch (e: any) {
    error.value = firstIssue(e, 'Could not save')
  }
  finally {
    busy.value = false
  }
}

// Logo
const logoVersion = ref(0)
const logoSrc = computed(() => `/api/settings/invoice/logo?v=${logoVersion.value}`)
const fileInput = ref<HTMLInputElement>()
async function pickLogo(ev: Event) {
  const file = (ev.target as HTMLInputElement).files?.[0]
  if (fileInput.value) fileInput.value.value = ''
  if (!file) return
  if (!(LOGO_TYPES as readonly string[]).includes(file.type)) return toast.add({ title: 'Use a PNG or JPEG image', color: 'error' })
  if (file.size > LOGO_MAX_BYTES) return toast.add({ title: 'That image is too large. Use one under 600 KB.', color: 'error' })
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  try {
    await $fetch('/api/settings/invoice/logo', { method: 'PUT', body: { mime: file.type, data: btoa(binary) } })
    hasLogo.value = true
    logoVersion.value++
    form.layout.showLogo = true
    toast.add({ title: 'Logo saved', color: 'success' })
    renderPreview()
  }
  catch (e: any) {
    toast.add({ title: firstIssue(e, 'Could not save the logo'), color: 'error' })
  }
}
async function removeLogo() {
  await $fetch('/api/settings/invoice/logo', { method: 'DELETE' })
  hasLogo.value = false
  renderPreview()
}

// Live preview: a sample invoice drawn by the server with what is on screen.
const previewUrl = ref('')
const previewError = ref('')
let seq = 0
async function renderPreview() {
  const mine = ++seq
  const parsed = InvoiceSettings.safeParse(form)
  if (!parsed.success) {
    previewError.value = parsed.error.issues[0]?.message ?? 'Check the settings'
    return
  }
  try {
    const blob = await $fetch<Blob>('/api/settings/invoice/preview', { method: 'POST', body: parsed.data, responseType: 'blob' })
    if (mine !== seq) return
    if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
    previewUrl.value = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }))
    previewError.value = ''
  }
  catch {
    if (mine === seq) previewError.value = 'The preview could not be drawn.'
  }
}
watchDebounced(form, renderPreview, { debounce: 500, deep: true })
onMounted(renderPreview)
onBeforeUnmount(() => previewUrl.value && URL.revokeObjectURL(previewUrl.value))

const HEADERS = [{ label: 'Firm on the left', value: 'left' }, { label: 'Firm on the right', value: 'right' }, { label: 'Centered', value: 'center' }]
const FONTS = [{ label: 'Sans serif (Public Sans)', value: 'sans' }, { label: 'Serif (Source Serif)', value: 'serif' }]
const SIZES = [{ label: 'Small', value: 'small' }, { label: 'Medium', value: 'medium' }, { label: 'Large', value: 'large' }]
const DETAIL = [{ label: 'List every entry', value: 'itemized' }, { label: 'One summary line', value: 'summary' }]
const SWATCHES = ['#1f2937', '#c2410c', '#1d4ed8', '#0f766e', '#7c2d12', '#000000']
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Invoice settings">
        <template #right>
          <span v-if="dirty" class="text-sm text-muted">Unsaved changes</span>
          <UButton label="Save" icon="i-lucide-check" :loading="busy" :disabled="!dirty" @click="save" />
        </template>
      </AppNavbar>
    </template>

    <template #body>
      <div class="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <div class="space-y-6">
          <UAlert v-if="error" color="error" variant="subtle" :title="error" />

          <UCard>
            <template #header>
              <h2 class="font-semibold">
                Your firm
              </h2>
              <p class="text-sm text-muted">
                Printed at the top of every invoice.
              </p>
            </template>
            <div class="space-y-4">
              <UFormField label="Firm name">
                <UInput v-model="form.firm.name" class="w-full" />
              </UFormField>
              <UFormField label="Address">
                <UTextarea v-model="form.firm.address" :rows="3" autoresize class="w-full" placeholder="Street&#10;City, State ZIP" />
              </UFormField>
              <div class="grid sm:grid-cols-2 gap-4">
                <UFormField label="Phone">
                  <UInput v-model="form.firm.phone" class="w-full" />
                </UFormField>
                <UFormField label="Email">
                  <UInput v-model="form.firm.email" class="w-full" />
                </UFormField>
                <UFormField label="Website">
                  <UInput v-model="form.firm.website" class="w-full" />
                </UFormField>
                <UFormField label="Extra line" hint="For example a tax ID">
                  <UInput v-model="form.firm.extra" class="w-full" />
                </UFormField>
              </div>
              <UFormField label="Logo" hint="PNG or JPEG, under 600 KB">
                <div class="flex flex-wrap items-center gap-3">
                  <img v-if="hasLogo" :src="logoSrc" alt="Current logo" class="h-12 max-w-48 object-contain rounded border border-default bg-white p-1">
                  <input ref="fileInput" type="file" accept="image/png,image/jpeg" class="hidden" @change="pickLogo">
                  <UButton color="neutral" variant="outline" icon="i-lucide-upload" :label="hasLogo ? 'Replace' : 'Upload a logo'" @click="fileInput?.click()" />
                  <UButton v-if="hasLogo" color="neutral" variant="ghost" label="Remove" @click="removeLogo" />
                </div>
              </UFormField>
            </div>
          </UCard>

          <UCard>
            <template #header>
              <h2 class="font-semibold">
                Numbering and terms
              </h2>
            </template>
            <div class="grid sm:grid-cols-2 gap-4">
              <UFormField label="Next invoice number" help="Set this one past your last Clio invoice. It must be higher than any invoice already issued here.">
                <UInput v-model="nextNumber" inputmode="numeric" class="w-full" />
              </UFormField>
              <UFormField label="Payment terms" help="Days from the invoice date to the due date. You can still change the due date on any invoice.">
                <UInput v-model.number="form.termsDays" type="number" min="0" max="365" class="w-full">
                  <template #trailing>
                    <span class="text-muted text-sm">days</span>
                  </template>
                </UInput>
              </UFormField>
            </div>
          </UCard>

          <UCard id="e-billing">
            <template #header>
              <h2 class="font-semibold">
                E-billing (LEDES)
              </h2>
              <p class="text-sm text-muted">
                For clients whose billing portal takes LEDES files. None of this is printed on invoices.
              </p>
            </template>
            <div class="space-y-4">
              <UFormField label="Firm tax ID" help="Your federal tax ID (EIN), as the portal has it.">
                <UInput v-model="form.ledes.firmId" placeholder="12-3456789" class="w-full sm:max-w-xs" />
              </UFormField>
              <div v-for="t in form.ledes.timekeepers" :key="t.userId" class="space-y-2">
                <p class="text-sm font-medium">
                  Timekeeper: {{ keeperName(t.userId) }}
                </p>
                <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <UFormField label="Timekeeper ID">
                    <UInput v-model="t.id" class="w-full" />
                  </UFormField>
                  <UFormField label="First name">
                    <UInput v-model="t.firstName" class="w-full" />
                  </UFormField>
                  <UFormField label="Last name">
                    <UInput v-model="t.lastName" class="w-full" />
                  </UFormField>
                  <UFormField label="Role">
                    <USelect v-model="t.classification" :items="CLASSIFICATIONS" class="w-full" />
                  </UFormField>
                </div>
              </div>
              <p class="text-sm text-muted">
                The ID, name and role must match what is registered in the client's portal.
              </p>
            </div>
          </UCard>

          <UCard>
            <template #header>
              <h2 class="font-semibold">
                Layout
              </h2>
            </template>
            <div class="space-y-4">
              <div class="grid sm:grid-cols-2 gap-4">
                <UFormField label="Header">
                  <USelect v-model="form.layout.header" :items="HEADERS" class="w-full" />
                </UFormField>
                <UFormField label="Typeface">
                  <USelect v-model="form.layout.font" :items="FONTS" class="w-full" />
                </UFormField>
                <UFormField label="Accent colour">
                  <div class="flex items-center gap-2">
                    <input v-model="form.layout.accentColor" type="color" class="h-8 w-10 rounded border border-default bg-transparent p-0.5 cursor-pointer" aria-label="Pick a colour">
                    <button
                      v-for="c in SWATCHES"
                      :key="c"
                      type="button"
                      class="size-6 rounded-full border border-default"
                      :class="form.layout.accentColor.toLowerCase() === c ? 'ring-2 ring-inverted ring-offset-2 ring-offset-default' : ''"
                      :style="{ backgroundColor: c }"
                      :aria-label="`Use ${c}`"
                      @click="form.layout.accentColor = c"
                    />
                  </div>
                </UFormField>
                <UFormField v-if="hasLogo" label="Logo size">
                  <USelect v-model="form.layout.logoSize" :items="SIZES" class="w-full" />
                </UFormField>
                <UFormField label="Time entries">
                  <USelect v-model="form.layout.timeDetail" :items="DETAIL" class="w-full" />
                </UFormField>
                <UFormField label="Expenses">
                  <USelect v-model="form.layout.expenseDetail" :items="DETAIL" class="w-full" />
                </UFormField>
              </div>
              <div class="grid sm:grid-cols-2 gap-x-4 gap-y-3">
                <USwitch v-if="hasLogo" v-model="form.layout.showLogo" label="Show the logo" />
                <USwitch v-if="hasLogo && form.layout.showLogo" v-model="form.layout.showFirmName" label="Firm name under the logo" />
                <USwitch v-model="form.layout.showDates" label="Date of each entry" />
                <USwitch v-model="form.layout.showHours" label="Hours" />
                <USwitch v-model="form.layout.showRate" label="Hourly rate" />
                <USwitch v-model="form.layout.showSectionTotals" label="Total under each section" />
                <div class="flex items-center gap-2">
                  <USwitch v-model="form.layout.showMatterNumber" label="Matter line, showing the" />
                  <USelect
                    v-model="form.layout.matterShows"
                    :items="MATTER_SHOWS"
                    :disabled="!form.layout.showMatterNumber"
                    size="xs"
                    class="w-28"
                    aria-label="What the matter line shows"
                  />
                </div>
                <USwitch v-model="form.layout.showMatterTitle" label="&quot;Re:&quot; line with the matter title" />
                <USwitch v-model="form.layout.showPaymentDetail" label="List each payment with its date" />
                <USwitch v-model="form.layout.showPageNumbers" label="Page numbers" />
              </div>
            </div>
          </UCard>

          <UCard>
            <template #header>
              <h2 class="font-semibold">
                Wording
              </h2>
              <p class="text-sm text-muted">
                Leave any box empty to leave that part off the invoice.
              </p>
            </template>
            <div class="space-y-4">
              <div class="grid sm:grid-cols-2 gap-4">
                <UFormField label="Title">
                  <UInput v-model="form.text.title" class="w-full" placeholder="Invoice" />
                </UFormField>
                <UFormField label="Heading for time">
                  <UInput v-model="form.text.timeHeading" class="w-full" />
                </UFormField>
                <UFormField label="Heading for flat fees">
                  <UInput v-model="form.text.feesHeading" class="w-full" />
                </UFormField>
                <UFormField label="Heading for expenses">
                  <UInput v-model="form.text.expensesHeading" class="w-full" />
                </UFormField>
                <UFormField label="Heading for credits and adjustments">
                  <UInput v-model="form.text.adjustmentsHeading" class="w-full" />
                </UFormField>
              </div>
              <UFormField label="Opening text" hint="Above the lines">
                <UTextarea v-model="form.text.intro" :rows="2" autoresize class="w-full" placeholder="For professional services rendered." />
              </UFormField>
              <UFormField label="Payment instructions" hint="Under the totals. Also available to email templates.">
                <UTextarea v-model="form.text.paymentInstructions" :rows="3" autoresize class="w-full" placeholder="Please make checks payable to…" />
              </UFormField>
              <UFormField label="Closing text">
                <UTextarea v-model="form.text.closing" :rows="2" autoresize class="w-full" />
              </UFormField>
              <UFormField label="Footer" hint="Small print at the foot of every page">
                <UTextarea v-model="form.text.footer" :rows="2" autoresize class="w-full" />
              </UFormField>
            </div>
          </UCard>
        </div>

        <div class="xl:sticky xl:top-0 self-start space-y-2">
          <div class="flex items-center gap-2 text-sm text-muted">
            <UIcon name="i-lucide-eye" class="size-4" />
            <span>Preview with a made-up invoice. It follows what you type, before you save.</span>
          </div>
          <UAlert v-if="previewError" color="warning" variant="subtle" :title="previewError" />
          <iframe
            v-if="previewUrl"
            :src="`${previewUrl}#toolbar=0&navpanes=0&view=FitH`"
            title="Invoice preview"
            class="w-full h-[calc(100vh-11rem)] min-h-[32rem] rounded-lg border border-default bg-white"
          />
        </div>
      </div>
    </template>
  </UDashboardPanel>
</template>
