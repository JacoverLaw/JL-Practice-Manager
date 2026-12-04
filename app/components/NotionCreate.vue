<script setup lang="ts">
import type { NotionCreatePlan } from '#shared/notion'

/**
 * Gives a matter its Client Hub page and task tag in Notion. Shows exactly
 * what would be added first; nothing reaches Notion until "Add to Notion".
 */
const props = defineProps<{ matterId: string, label?: string }>()
const emit = defineEmits<{ done: [] }>()
const toast = useToast()

const open = ref(false)
const plan = ref<NotionCreatePlan | null>(null)
const name = ref('')
const want = reactive({ page: true, tag: true })
const busy = ref(false)
const checking = ref(false)
const error = ref('')

async function check(withName?: string) {
  checking.value = true
  error.value = ''
  try {
    plan.value = await $fetch<NotionCreatePlan>(`/api/matters/${props.matterId}/notion/create`, { query: withName ? { name: withName } : {} })
    name.value = plan.value.name
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not read Notion'
  }
  finally {
    checking.value = false
  }
}
async function start() {
  plan.value = null
  Object.assign(want, { page: true, tag: true })
  open.value = true
  await check()
}
const renamed = computed(() => !!plan.value && name.value.trim() !== plan.value.name)
const nothingToAdd = computed(() => !!plan.value && plan.value.page.action === 'keep' && plan.value.tag.action === 'keep')

async function add() {
  if (!plan.value) return
  busy.value = true
  error.value = ''
  try {
    const res = await $fetch(`/api/matters/${props.matterId}/notion/create`, { method: 'POST', body: { name: plan.value.name, page: want.page, tag: want.tag } })
    open.value = false
    const parts = [res.page ? 'page added' : null, res.tag ? `tag "${res.tag}" added` : null].filter(Boolean)
    if (res.viewProblem) toast.add({ title: 'The page was added, but not its open tasks list', description: res.viewProblem, color: 'warning' })
    toast.add({ title: parts.length ? `Notion: ${parts.join(' and ')}` : 'Tied to what was already in Notion', color: 'success' })
    emit('done')
  }
  catch (e: any) {
    error.value = e?.data?.statusMessage || 'Could not add to Notion'
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <UButton color="neutral" variant="outline" size="xs" icon="i-lucide-plus" :label="label ?? 'Add to Notion'" @click="start" />
  <UModal v-model:open="open" title="Add this matter to Notion" description="Review what will be added. The page is marked Active or Inactive to match the matter; nothing else already in Notion is changed.">
    <template #body>
      <div class="space-y-4">
        <p v-if="checking && !plan" class="text-sm text-muted">
          Reading Notion…
        </p>
        <template v-if="plan">
          <UFormField label="Notion name" help="Used for both the Client Hub page and the task tag.">
            <div class="flex gap-2">
              <UInput v-model="name" class="flex-1" maxlength="200" :disabled="plan.page.action === 'keep'" @keydown.enter.prevent="check(name.trim())" />
              <UButton v-if="renamed" color="neutral" variant="outline" label="Check" :loading="checking" @click="check(name.trim())" />
            </div>
          </UFormField>
          <div class="space-y-3 text-sm">
            <UCheckbox v-model="want.page" :disabled="plan.page.action === 'keep'">
              <template #label>
                <span v-if="plan.page.action === 'create'">Add a new page <span class="font-medium text-highlighted">{{ plan.page.title }}</span> to the Client Hub</span>
                <span v-else-if="plan.page.action === 'link'">Use the Client Hub page <span class="font-medium text-highlighted">{{ plan.page.title }}</span> that is already there</span>
                <span v-else>Already tied to the Client Hub page <span class="font-medium text-highlighted">{{ plan.page.title }}</span></span>
              </template>
              <template v-if="plan.page.action === 'create'" #description>
                Made from the Client Hub's usual template, with a list of the matter's open tasks.
              </template>
            </UCheckbox>
            <UCheckbox v-model="want.tag">
              <template #label>
                <span v-if="plan.tag.action === 'create'">Add the tag <span class="font-medium text-highlighted">{{ plan.tag.name }}</span> to the task list</span>
                <span v-else>Use the task tag <span class="font-medium text-highlighted">{{ plan.tag.name }}</span> that is already there</span>
              </template>
              <template v-if="plan.tag.action === 'create'" #description>
                Tasks you give this tag in Notion or ASJTasks then show on the matter.
              </template>
            </UCheckbox>
          </div>
          <UAlert v-if="plan.page.problem && want.page" color="warning" variant="subtle" :title="plan.page.problem" />
        </template>
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <div class="flex justify-end gap-2">
          <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
          <UButton
            :label="nothingToAdd ? 'Nothing to add' : 'Add to Notion'" :loading="busy"
            :disabled="!plan || renamed || nothingToAdd || (!want.page && !want.tag) || (want.page && !!plan.page.problem)" @click="add"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>
