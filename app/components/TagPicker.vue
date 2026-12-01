<script setup lang="ts">
/** Pick any number of tags; typing a new name offers to create it. */
interface Tag { id: string, name: string, color: string }

const model = defineModel<string[]>({ required: true })
const props = defineProps<{ tags: Tag[] }>()
const emit = defineEmits<{ created: [tag: Tag] }>()

const local = ref<Tag[]>([])
const items = computed(() => [...props.tags, ...local.value.filter(l => !props.tags.some(t => t.id === l.id))])

async function create(name: string) {
  const tag = await $fetch<Tag>('/api/tags', { method: 'POST', body: { name } })
  local.value.push(tag)
  if (!model.value.includes(tag.id)) model.value = [...model.value, tag.id]
  emit('created', tag)
}
</script>

<template>
  <USelectMenu
    v-model="model"
    :items="items"
    value-key="id"
    label-key="name"
    multiple
    create-item
    placeholder="Add tags"
    class="w-full"
    @create="create"
  />
</template>
