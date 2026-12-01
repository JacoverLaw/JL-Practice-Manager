<script setup lang="ts">
definePageMeta({ area: 'practice' })
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <UDashboardNavbar title="Time and expenses" />
    </template>
    <template #body>
      <TimeExpensePanel />
    </template>
  </UDashboardPanel>
</template>
