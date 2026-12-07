<script setup lang="ts">
import { matterLabel } from '#shared/practice'

/** Shows what a conflict search found, grouped by the name that was searched. */
interface Involvement { matterId: string, number: string, title: string, clientName: string, role: string }
interface IntakeHit { intakeId: string, title: string, clientName: string, role: string, stage: string }
interface Match { kind: 'contact' | 'matter' | 'intake', id: string, name: string, score: number, involvements: Involvement[], intakes?: IntakeHit[] }

const STAGE_NOTE: Record<string, string> = { not_hired: 'did not hire you', declined: 'you declined', converted: 'became a client' }
const intakeLine = (i: IntakeHit) => `${i.role}${i.role.startsWith('Prospective') || i.role.startsWith('Contact for') ? '' : ' named by prospect'} · ${i.clientName}, ${i.title}${STAGE_NOTE[i.stage] ? ` (${STAGE_NOTE[i.stage]})` : ''}`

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
            <UIcon :name="m.kind === 'matter' ? 'i-lucide-briefcase' : m.kind === 'intake' ? 'i-lucide-inbox' : 'i-lucide-user'" class="size-4 text-muted" />
            <NuxtLink :to="m.kind === 'matter' ? `/matters/${m.id}` : m.kind === 'intake' ? `/intake/${m.id}` : `/contacts/${m.id}`" target="_blank" class="font-medium text-highlighted hover:underline">
              {{ m.name }}
            </NuxtLink>
            <span class="text-muted">{{ m.kind === 'matter' ? 'Matter title' : m.kind === 'intake' ? 'Named on an intake' : 'Contact' }}</span>
          </div>
          <ul v-if="m.involvements.length" class="mt-1 ml-6 space-y-0.5 text-muted">
            <li v-for="i in m.involvements" :key="i.matterId + i.role">
              {{ i.role }} on
              <NuxtLink :to="`/matters/${i.matterId}`" target="_blank" class="hover:underline">{{ matterLabel(i) }}</NuxtLink>
            </li>
          </ul>
          <ul v-if="m.intakes?.length" class="mt-1 ml-6 space-y-0.5 text-muted">
            <li v-for="i in m.intakes" :key="i.intakeId + i.role">
              <NuxtLink :to="`/intake/${i.intakeId}`" target="_blank" class="hover:underline">{{ intakeLine(i) }}</NuxtLink>
            </li>
          </ul>
          <p v-if="m.kind === 'contact' && !m.involvements.length && !m.intakes?.length" class="mt-1 ml-6 text-muted">
            In your contacts, not tied to any matter.
          </p>
        </li>
      </ul>
    </div>
  </div>
</template>
