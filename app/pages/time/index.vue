<script setup lang="ts">
definePageMeta({ area: 'practice' })

const panel = useTemplateRef<{ addTime: () => void, addExpense: () => void, startTimer: () => void }>('panel')
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Time and expenses">
        <template #right>
          <UButton color="neutral" variant="ghost" icon="i-lucide-mail-search" label="Capture time" to="/time/capture" />
          <UButton color="neutral" variant="ghost" icon="i-lucide-timer" label="Start timer" @click="panel?.startTimer()" />
          <UButton color="neutral" variant="outline" icon="i-lucide-receipt" label="Add expense" @click="panel?.addExpense()" />
          <UButton icon="i-lucide-plus" label="Add time" @click="panel?.addTime()" />
        </template>
      </AppNavbar>
    </template>
    <template #body>
      <TimeExpensePanel ref="panel" />
    </template>
  </UDashboardPanel>
</template>
