<script setup lang="ts">
const { user, fetch: refreshSession } = useUserSession()
const toast = useToast()

const setup = ref<{ secret: string, qr: string } | null>(null)
const code = ref('')
const busy = ref(false)
const error = ref('')

async function start() {
  busy.value = true
  error.value = ''
  try {
    setup.value = await $fetch('/api/auth/totp/setup', { method: 'POST' })
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not start setup'
  }
  finally {
    busy.value = false
  }
}

async function confirm() {
  busy.value = true
  error.value = ''
  try {
    await $fetch('/api/auth/totp/enable', { method: 'POST', body: { code: code.value } })
    await refreshSession()
    setup.value = null
    code.value = ''
    toast.add({ title: 'Two-step sign-in is on', color: 'success' })
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not verify the code'
  }
  finally {
    busy.value = false
  }
}

const pw = reactive({ current: '', next: '', again: '' })
const pwBusy = ref(false)
const pwError = ref('')

async function changePassword() {
  pwError.value = ''
  if (pw.next !== pw.again) {
    pwError.value = 'The two new passwords do not match'
    return
  }
  pwBusy.value = true
  try {
    await $fetch('/api/auth/password', { method: 'POST', body: { current: pw.current, next: pw.next } })
    Object.assign(pw, { current: '', next: '', again: '' })
    toast.add({ title: 'Password changed', color: 'success' })
  }
  catch (e: any) {
    pwError.value = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Could not change the password'
  }
  finally {
    pwBusy.value = false
  }
}
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Security" />
    </template>
    <template #body>
      <UCard class="max-w-xl">
        <template #header>
          <div class="flex items-center justify-between gap-3">
            <h2 class="font-semibold">
              Two-step sign-in
            </h2>
            <UBadge v-if="user?.totpEnabled" color="success" variant="subtle" label="On" />
            <UBadge v-else color="warning" variant="subtle" label="Off" />
          </div>
        </template>

        <p v-if="user?.totpEnabled" class="text-sm text-muted">
          You are asked for a code from your authenticator app each time you sign in.
        </p>

        <div v-else-if="!setup" class="space-y-4">
          <p class="text-sm text-muted">
            Use an authenticator app such as 1Password, Google Authenticator or Authy to generate a code at each sign-in.
          </p>
          <UButton label="Set up authenticator" :loading="busy" @click="start" />
        </div>

        <form v-else class="space-y-4" @submit.prevent="confirm">
          <p>Scan this code with your authenticator app, then enter the 6-digit code it shows.</p>
          <img :src="setup.qr" alt="QR code for your authenticator app" width="220" height="220" class="rounded-lg border border-default">
          <p class="text-sm text-muted">
            Or enter this key by hand: <code class="font-mono break-all">{{ setup.secret }}</code>
          </p>
          <UFormField label="Authenticator code" name="code">
            <UInput v-model="code" inputmode="numeric" autocomplete="one-time-code" required />
          </UFormField>
          <UButton type="submit" label="Turn on" :loading="busy" />
        </form>

        <UAlert v-if="error" color="error" variant="subtle" :title="error" class="mt-4" />
      </UCard>

      <UCard class="max-w-xl">
        <template #header>
          <h2 class="font-semibold">
            Password
          </h2>
        </template>
        <form class="space-y-4" @submit.prevent="changePassword">
          <UFormField label="Current password">
            <UInput v-model="pw.current" type="password" autocomplete="current-password" required class="w-full" />
          </UFormField>
          <UFormField label="New password" hint="At least 12 characters">
            <UInput v-model="pw.next" type="password" autocomplete="new-password" required minlength="12" class="w-full" />
          </UFormField>
          <UFormField label="New password again">
            <UInput v-model="pw.again" type="password" autocomplete="new-password" required class="w-full" />
          </UFormField>
          <UAlert v-if="pwError" color="error" variant="subtle" :title="pwError" />
          <UButton type="submit" color="neutral" variant="outline" label="Change password" :loading="pwBusy" />
        </form>
      </UCard>
    </template>
  </UDashboardPanel>
</template>
