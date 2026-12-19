<script setup lang="ts">
import { ASK_EXAMPLES, ASK_QUESTION_MAX, type AskReply } from '#shared/ask'

/**
 * Ask your books: a plain-English question, answered by Claude from the
 * app's data through read-only views. Follow-up questions keep the earlier
 * questions and answers of the conversation.
 */
definePageMeta({ area: 'reports' })

const { user } = useUserSession()
const { data: status } = await useFetch('/api/ask/status')

interface Turn { question: string, reply: AskReply | null, error: string | null }
const turns = ref<Turn[]>([])
const question = ref('')
const busy = ref(false)
const bottom = ref<HTMLElement | null>(null)

const examples = computed(() => [
  ...ASK_EXAMPLES.money,
  ...(user.value?.role === 'owner' ? ASK_EXAMPLES.practice : [])
])

async function ask(text?: string) {
  const q = (text ?? question.value).trim()
  if (!q || busy.value) return
  const history = turns.value
    .filter(t => t.reply)
    .map(t => ({ question: t.question, answer: [t.reply!.answer, t.reply!.caveats].filter(Boolean).join('\n\n') }))
  const turn = reactive<Turn>({ question: q, reply: null, error: null })
  turns.value.push(turn)
  question.value = ''
  busy.value = true
  await nextTick()
  bottom.value?.scrollIntoView({ behavior: 'smooth' })
  try {
    turn.reply = await $fetch<AskReply>('/api/ask', { method: 'POST', body: { question: q, history } })
  }
  catch (e: any) {
    turn.error = e?.data?.data?.issues?.[0]?.message || e?.data?.statusMessage || 'Something went wrong. Try again.'
  }
  finally {
    busy.value = false
    await nextTick()
    bottom.value?.scrollIntoView({ behavior: 'smooth' })
  }
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    ask()
  }
}

function startOver() {
  turns.value = []
  question.value = ''
}

const paragraphs = (text: string) => text.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean)
</script>

<template>
  <UDashboardPanel>
    <template #header>
      <AppNavbar title="Ask your books">
        <template #right>
          <UButton v-if="turns.length" color="neutral" variant="ghost" icon="i-lucide-rotate-ccw" label="New conversation" :disabled="busy" @click="startOver" />
        </template>
      </AppNavbar>
    </template>

    <template #body>
      <div class="max-w-3xl mx-auto w-full space-y-6 pb-4">
        <UAlert
          v-if="status && !status.ready"
          color="warning"
          variant="subtle"
          icon="i-lucide-key-round"
          title="Not set up yet"
          :description="status.canSetUp ? 'Ask your books uses the same Anthropic API key as receipt scanning. Add one under Settings, Integrations.' : 'Ask your books needs an Anthropic API key, which the firm\'s owner adds under Settings.'"
          :actions="status.canSetUp ? [{ label: 'Open Integrations', to: '/settings/integrations?i=anthropic', color: 'warning', variant: 'outline' }] : []"
        />

        <div v-if="!turns.length" class="space-y-4 pt-6">
          <div class="text-center space-y-1">
            <UIcon name="i-lucide-messages-square" class="size-9 text-muted" />
            <h1 class="text-lg font-semibold">
              Ask a question about the books
            </h1>
            <p class="text-sm text-muted max-w-lg mx-auto">
              Claude looks it up in the app's data and answers in plain English, showing how it found the figures. It can only read: nothing is changed.
            </p>
          </div>
          <div class="grid sm:grid-cols-2 gap-2">
            <button
              v-for="e in examples"
              :key="e"
              type="button"
              class="text-left text-sm rounded-lg border border-default px-3 py-2 hover:bg-elevated disabled:opacity-50"
              :disabled="!status?.ready"
              @click="ask(e)"
            >
              {{ e }}
            </button>
          </div>
        </div>

        <div v-for="(t, i) in turns" :key="i" class="space-y-3">
          <div class="flex justify-end">
            <div class="rounded-2xl bg-elevated px-4 py-2 max-w-[85%] whitespace-pre-wrap">
              {{ t.question }}
            </div>
          </div>

          <div v-if="!t.reply && !t.error" class="flex items-center gap-2 text-sm text-muted">
            <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
            Looking through the books. This can take up to a minute.
          </div>

          <UAlert v-else-if="t.error" color="error" variant="subtle" :title="t.error" />

          <div v-else-if="t.reply" class="space-y-3">
            <p v-for="(p, j) in paragraphs(t.reply.answer)" :key="j" class="leading-relaxed whitespace-pre-line">
              {{ p }}
            </p>

            <div v-if="t.reply.table && t.reply.table.rows.length" class="overflow-x-auto rounded-lg border border-default">
              <table class="min-w-full text-sm">
                <thead class="bg-elevated/50">
                  <tr>
                    <th v-for="(c, k) in t.reply.table.columns" :key="k" class="px-3 py-2 text-left font-medium whitespace-nowrap">
                      {{ c }}
                    </th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-default">
                  <tr v-for="(r, k) in t.reply.table.rows.slice(0, 100)" :key="k">
                    <td v-for="(cell, n) in r" :key="n" class="px-3 py-1.5" :class="/^-?\$|^-?[\d,]+\.\d\d$/.test(cell) ? 'text-right tabular-nums whitespace-nowrap' : ''">
                      {{ cell }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <p v-if="t.reply.caveats" class="text-sm text-muted flex gap-1.5">
              <UIcon name="i-lucide-info" class="size-4 shrink-0 mt-0.5" />
              <span>{{ t.reply.caveats }}</span>
            </p>

            <details v-if="t.reply.queries.length" class="text-sm">
              <summary class="cursor-pointer text-muted hover:text-default select-none">
                How I found this ({{ t.reply.queries.length }} {{ t.reply.queries.length === 1 ? 'lookup' : 'lookups' }})
              </summary>
              <ol class="mt-2 space-y-3">
                <li v-for="(q, k) in t.reply.queries" :key="k" class="space-y-1">
                  <p>
                    <span class="font-medium">{{ q.purpose || 'Lookup' }}</span>
                    <span v-if="q.error" class="text-error"> · failed: {{ q.error }}</span>
                    <span v-else class="text-muted"> · {{ q.rowCount }} {{ q.rowCount === 1 ? 'row' : 'rows' }}</span>
                  </p>
                  <pre class="text-xs bg-elevated rounded-md p-2 overflow-x-auto whitespace-pre-wrap">{{ q.sql }}</pre>
                </li>
              </ol>
            </details>
          </div>
        </div>

        <div ref="bottom" />
      </div>
    </template>

    <template #footer>
      <form class="max-w-3xl mx-auto w-full flex items-end gap-2 p-3" @submit.prevent="ask()">
        <UTextarea
          v-model="question"
          :rows="1"
          :maxrows="6"
          autoresize
          :maxlength="ASK_QUESTION_MAX"
          class="flex-1"
          :placeholder="turns.length ? 'Ask a follow-up…' : 'What did we spend on USPTO fees this year?'"
          :disabled="!status?.ready"
          aria-label="Your question"
          @keydown="onKey"
        />
        <UButton type="submit" icon="i-lucide-send-horizontal" label="Ask" :loading="busy" :disabled="!question.trim() || !status?.ready" />
      </form>
    </template>
  </UDashboardPanel>
</template>
