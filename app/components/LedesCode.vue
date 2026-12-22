<script setup lang="ts">
/** Picks a billing code from a list, or takes one the client made up. */
const model = defineModel<string | null>({ required: true })
const props = defineProps<{ items: { value: string, label: string }[], placeholder: string }>()

const all = computed(() => model.value && !props.items.some(i => i.value === model.value) ? [{ value: model.value, label: model.value }, ...props.items] : props.items)
const open = ref(false)
const search = ref('')
/** The menu stays open after a typed code by itself, and would take whatever is typed next. */
function useOwn(v: string) {
  model.value = v.trim().slice(0, 20) || null
  search.value = ''
  open.value = false
}
</script>

<template>
  <USelectMenu
    v-model:open="open"
    v-model:search-term="search"
    :model-value="model ?? undefined"
    :items="all"
    value-key="value"
    :filter-fields="['label']"
    :placeholder="placeholder"
    :aria-label="placeholder"
    create-item
    clear
    size="sm"
    class="w-full"
    :ui="{ content: 'min-w-80' }"
    @update:model-value="v => model = (v as string | undefined) || null"
    @create="useOwn"
  >
    <span class="truncate" :class="model ? 'font-mono' : 'text-dimmed'">{{ model || placeholder }}</span>
    <template #create-item-label="{ item }">
      Use "{{ item }}"
    </template>
  </USelectMenu>
</template>
