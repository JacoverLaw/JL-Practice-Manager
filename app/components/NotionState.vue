<script setup lang="ts">
import type { MatterNotion } from '#shared/notion'

/** Says why nothing from Notion is showing, when that is the case. Renders nothing when all is well. */
defineProps<{ notion: MatterNotion | null | undefined, loading?: boolean, matterNumber?: string }>()
defineEmits<{ created: [] }>()
</script>

<template>
  <p v-if="loading" class="text-sm text-muted py-2">
    Reading Notion…
  </p>
  <div v-else-if="notion?.state === 'not-connected'" class="text-sm text-muted py-2">
    Notion is not connected.
    <ULink to="/settings/integrations?i=notion" class="text-primary">
      Set it up
    </ULink>
  </div>
  <div v-else-if="notion?.state === 'not-linked'" class="text-sm text-muted py-2 flex flex-wrap items-center gap-x-3 gap-y-2">
    <span>This matter has no Notion page or tag yet.</span>
    <NotionCreate :matter-id="notion.matterId" @done="$emit('created')" />
    <ULink :to="{ path: '/settings/notion', query: matterNumber ? { q: matterNumber } : {} }" class="text-primary">
      Tie it to an existing one
    </ULink>
  </div>
  <UAlert v-else-if="notion?.problem" color="warning" variant="subtle" icon="i-lucide-triangle-alert" :title="notion.problem" class="mb-2" />
</template>
