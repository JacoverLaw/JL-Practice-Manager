<script setup lang="ts" generic="T">
import { useLocalStorage } from '@vueuse/core'
import type { DropdownMenuItem, TableColumn, TableRow } from '@nuxt/ui'
import type { DataColumn } from '~/utils/table'

/**
 * The app's list table. On top of the plain table it adds sorting by a click
 * on a heading, dragging a heading's edge to resize, and a Columns menu to
 * choose what is shown. Each list remembers its layout in this browser under
 * its `name`.
 *
 * See DataColumn for the per-column settings.
 */
const props = defineProps<{
  name: string
  data: T[]
  columns: DataColumn<T>[]
  loading?: boolean
  /** The list could not be read. Says so, rather than looking like an empty list. */
  failed?: boolean
  onSelect?: (e: Event, row: TableRow<T>) => void
  /** Sort applied until the user picks their own. */
  defaultSort?: { id: string, desc: boolean }
}>()

defineEmits<{ retry: [] }>()

defineSlots<Record<string, (props: { row: TableRow<T> }) => any>>()
const slots = useSlots() as Record<string, ((props?: unknown) => unknown) | undefined>

interface Layout { sorting?: { id: string, desc: boolean }[], hidden?: Record<string, boolean>, widths?: Record<string, number> }
const layout = useLocalStorage<Layout>(`jlpm.table.${props.name}`, {}, { mergeDefaults: true })

const idOf = (c: DataColumn<T>) => String((c as { id?: string }).id ?? (c as { accessorKey?: string }).accessorKey)
const labelOf = (c: DataColumn<T>) => c.label ?? (typeof c.header === 'string' && c.header ? c.header : idOf(c))
const rightAligned = (c: DataColumn<T>) => String((c.meta as { class?: { th?: string } } | undefined)?.class?.th ?? '').includes('text-right')

const sorting = computed({
  get: () => layout.value.sorting ?? (props.defaultSort ? [props.defaultSort] : []),
  set: v => layout.value = { ...layout.value, sorting: v }
})
const visibility = computed({
  get: () => Object.fromEntries(props.columns.map(c => [idOf(c), !(layout.value.hidden?.[idOf(c)] ?? c.hidden ?? false)])),
  set: v => layout.value = { ...layout.value, hidden: Object.fromEntries(Object.entries(v).map(([k, on]) => [k, !on])) }
})
const widths = computed(() => layout.value.widths ?? {})

const sized = (id: string) => {
  const w = widths.value[id]
  return w ? { width: `${w}px`, minWidth: `${w}px`, maxWidth: `${w}px`, overflow: 'hidden', textOverflow: 'ellipsis' } : {}
}
const cols = computed(() => props.columns.map((c) => {
  const id = idOf(c)
  const { label: _l, sortable, fixed: _f, hidden: _h, wrap, ...rest } = c
  const cls = (rest.meta as { class?: { th?: string, td?: string } } | undefined)?.class
  return {
    ...rest,
    enableSorting: sortable !== false,
    sortUndefined: 'last',
    meta: { ...rest.meta, class: wrap ? { ...cls, td: `${cls?.td ?? ''} whitespace-normal min-w-36` } : cls, style: { th: () => sized(id), td: () => sized(id) } }
  } as TableColumn<T>
}))

const menu = computed<DropdownMenuItem[][]>(() => [
  props.columns.filter(c => !c.fixed).map(c => ({
    label: labelOf(c),
    type: 'checkbox' as const,
    checked: visibility.value[idOf(c)],
    onUpdateChecked: (on: boolean) => visibility.value = { ...visibility.value, [idOf(c)]: on },
    onSelect: (e: Event) => e.preventDefault()
  })),
  [{ label: 'Reset columns', icon: 'i-lucide-rotate-ccw', onSelect: () => layout.value = {} }]
])
const changed = computed(() => Object.keys(layout.value).length > 0)

// Dragging a heading's edge
function startResize(e: PointerEvent, id: string) {
  const th = (e.target as HTMLElement).closest('th')
  if (!th) return
  const startX = e.clientX
  const startWidth = th.getBoundingClientRect().width
  const move = (m: PointerEvent) => {
    layout.value = { ...layout.value, widths: { ...widths.value, [id]: Math.max(48, Math.round(startWidth + m.clientX - startX)) } }
  }
  const stop = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', stop)
    document.body.style.removeProperty('cursor')
    document.body.style.removeProperty('user-select')
  }
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', stop)
}
function resetWidth(id: string) {
  const { [id]: _gone, ...rest } = widths.value
  layout.value = { ...layout.value, widths: rest }
}
</script>

<template>
  <div class="space-y-2">
    <div class="flex flex-wrap items-center gap-2">
      <component :is="slots.toolbar" v-if="slots.toolbar" />
      <span class="flex-1" />
      <UDropdownMenu :items="menu" :content="{ align: 'end' }">
        <UButton color="neutral" variant="outline" size="xs" icon="i-lucide-columns-3" label="Columns" :class="changed ? 'text-primary' : ''" />
      </UDropdownMenu>
    </div>
    <UAlert
      v-if="failed"
      color="error"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      title="This list could not be loaded."
      :actions="[{ label: 'Try again', color: 'neutral', variant: 'outline', loading, onClick: () => $emit('retry') }]"
    />
    <UTable
      v-else
      v-model:sorting="sorting"
      v-model:column-visibility="visibility"
      :data="data"
      :columns="cols"
      :loading="loading"
      :on-select="onSelect"
      class="border border-default rounded-lg"
      :ui="{ th: 'relative group/th', tr: onSelect ? 'cursor-pointer' : '' }"
    >
      <template v-for="c in columns" :key="idOf(c)" #[`${idOf(c)}-header`]="{ column }">
        <component :is="slots[`${idOf(c)}-header`]" v-if="slots[`${idOf(c)}-header`]" />
        <template v-else>
          <button
            v-if="column.getCanSort()"
            type="button"
            class="inline-flex items-center gap-1 -mx-1 px-1 rounded hover:text-highlighted"
            :class="rightAligned(c) ? 'flex-row-reverse' : ''"
            :title="`Sort by ${labelOf(c)}`"
            @click="column.toggleSorting()"
          >
            <span class="whitespace-nowrap">{{ labelOf(c) }}</span>
            <UIcon
              :name="column.getIsSorted() === 'asc' ? 'i-lucide-arrow-up' : column.getIsSorted() === 'desc' ? 'i-lucide-arrow-down' : 'i-lucide-arrow-up-down'"
              class="size-3.5 shrink-0"
              :class="column.getIsSorted() ? 'text-primary' : 'opacity-0 group-hover/th:opacity-60'"
            />
          </button>
          <span v-else>{{ typeof c.header === 'string' ? c.header : '' }}</span>
        </template>
        <span
          v-if="!c.fixed"
          class="absolute right-0 top-1 bottom-1 w-2 cursor-col-resize touch-none select-none after:absolute after:right-0.5 after:inset-y-0 after:w-px after:bg-(--ui-border-accented) after:opacity-0 hover:after:opacity-100 group-hover/th:after:opacity-60"
          role="separator"
          :aria-label="`Resize ${labelOf(c)}`"
          title="Drag to resize. Double-click to reset."
          @pointerdown.prevent.stop="startResize($event, idOf(c))"
          @dblclick.stop="resetWidth(idOf(c))"
          @click.stop
        />
      </template>
      <template v-for="name in Object.keys(slots).filter(n => n !== 'toolbar' && !n.endsWith('-header'))" :key="name" #[name]="slotProps">
        <component :is="slots[name]" v-bind="slotProps" />
      </template>
    </UTable>
  </div>
</template>
