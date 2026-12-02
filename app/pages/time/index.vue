<script setup lang="ts">
definePageMeta({ area: 'practice' })
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Time and expenses" />
    </template>
    <template #body>
      <TimeExpensePanel />
    </template>
  </UDashboardPanel>
</template>
