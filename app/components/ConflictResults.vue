<script setup lang="ts">
import { matterLabel } from '#shared/practice'

/** Shows what a conflict search found, grouped by the name that was searched. */
interface Involvement { matterId: string, number: string, title: string, clientName: string, role: string }
interface Match { kind: 'contact' | 'matter', id: string, name: string, score: number, involvements: Involvement[] }

defineProps<{ results: { term: string, matches: Match[] }[] }>()
</script>

<template>
  <div class="space-y-3">
    <div v-for="r in results" :key="r.term" class="rounded-lg border border-default">
      <div class="flex items-center gap-2 px-3 py-2 bg-elevated/50 rounded-t-lg">
        <UIcon
          :name="r.matches.length ? 'i-lucide-triangle-alert' : 'i-lucide-circle-check'"
          :class="r.matches.length ? 'text-warning' : 'text-success'"
          class="size-4"
        />
        <span class="font-medium">{{ r.term }}</span>
        <span class="ml-auto text-sm text-muted">{{ r.matches.length ? `${r.matches.length} possible ${r.matches.length === 1 ? 'match' : 'matches'}` : 'No matches' }}</span>
      </div>
      <ul v-if="r.matches.length" class="divide-y divide-default">
        <li v-for="m in r.matches" :key="m.kind + m.id" class="px-3 py-2 text-sm">
          <div class="flex items-center gap-2">
            <UIcon :name="m.kind === 'matter' ? 'i-lucide-briefcase' : 'i-lucide-user'" class="size-4 text-muted" />
            <NuxtLink :to="m.kind === 'matter' ? `/matters/${m.id}` : `/contacts/${m.id}`" target="_blank" class="font-medium text-highlighted hover:underline">
              {{ m.name }}
            </NuxtLink>
            <span class="text-muted">{{ m.kind === 'matter' ? 'Matter title' : 'Contact' }}</span>
          </div>
          <ul v-if="m.involvements.length" class="mt-1 ml-6 space-y-0.5 text-muted">
            <li v-for="i in m.involvements" :key="i.matterId + i.role">
              {{ i.role }} on
              <NuxtLink :to="`/matters/${i.matterId}`" target="_blank" class="hover:underline">{{ matterLabel(i) }}</NuxtLink>
            </li>
          </ul>
          <p v-else-if="m.kind === 'contact'" class="mt-1 ml-6 text-muted">
            In your contacts, not tied to any matter.
          </p>
        </li>
      </ul>
    </div>
  </div>
</template>
