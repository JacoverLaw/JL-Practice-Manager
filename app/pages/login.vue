<script setup lang="ts">
definePageMeta({ layout: 'auth' })

const route = useRoute()
const { fetch: refreshSession } = useUserSession()

const state = reactive({ email: '', password: '', code: '' })
const needsCode = ref(false)
const loading = ref(false)
const error = ref('')
const expired = computed(() => route.query.expired === '1')

async function submit() {
  loading.value = true
  error.value = ''
  try {
    const res = await $fetch('/api/auth/login', {
      method: 'POST',
      body: { email: state.email, password: state.password, code: needsCode.value ? state.code : undefined }
    })
    if (res.totpRequired) {
      needsCode.value = true
      return
    }
    await refreshSession()
    const next = typeof route.query.next === 'string' && route.query.next.startsWith('/') ? route.query.next : '/'
    await navigateTo(next)
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || e?.statusMessage || 'Could not sign in'
  }
  finally {
    loading.value = false
  }
}
</script>

<template>
  <UCard class="w-full max-w-sm">
    <div class="flex items-center gap-2.5 mb-6">
      <div class="size-8 rounded-lg bg-primary text-inverted text-sm font-bold flex items-center justify-center">
        JL
      </div>
      <h1 class="text-lg font-semibold">
        JL Practice Manager
      </h1>
    </div>

    <form class="space-y-4" @submit.prevent="submit">
      <template v-if="!needsCode">
        <UFormField label="Email" name="email">
          <UInput v-model="state.email" type="email" autocomplete="username" required autofocus class="w-full" />
        </UFormField>
        <UFormField label="Password" name="password">
          <UInput v-model="state.password" type="password" autocomplete="current-password" required class="w-full" />
        </UFormField>
      </template>
      <UFormField v-else label="Authenticator code" name="code" help="Enter the 6-digit code from your authenticator app.">
        <UInput v-model="state.code" inputmode="numeric" autocomplete="one-time-code" required autofocus class="w-full" />
      </UFormField>

      <UAlert v-if="error" color="error" variant="subtle" :title="error" />
      <UAlert
        v-else-if="expired"
        color="warning"
        variant="subtle"
        title="Your sign-in expired. Sign in again to pick up where you left off."
      />

      <UButton type="submit" block :loading="loading" :label="needsCode ? 'Verify' : 'Sign in'" />
    </form>
  </UCard>
</template>
