<script setup lang="ts">
import type { AccountType } from '#shared/accounting'
import { matterLabel } from '#shared/practice'
import { guessContactType, sameLabel } from '#shared/pickers'
import { canAccess } from '#shared/roles'
import type { AccountRow } from '~/components/AccountModal.vue'
import type { QuickMatter } from '~/components/QuickMatterModal.vue'

/**
 * The search-and-pick menu for contacts, clients, vendors, matters and
 * accounts. When what you type is not in the list it offers "Add new", opens
 * a short form filled in with what you typed, and picks the new record once
 * it is saved, without leaving the window you are in.
 *
 * Anything else given (placeholder, icon, size, clear, virtualize,
 * filter-fields, class, aria-label) goes to the menu itself.
 */
defineOptions({ inheritAttrs: false })

type Kind = 'contact' | 'client' | 'vendor' | 'company' | 'person' | 'matter' | 'account'
const model = defineModel<string | undefined | null>()
const props = withDefaults(defineProps<{
  kind: Kind
  items: Record<string, any>[]
  /** The field the items show. */
  labelKey?: string
  /** The type a new account starts as. */
  accountType?: AccountType
  /** A client a new matter starts with. */
  clientId?: string
}>(), { labelKey: 'label', accountType: 'expense', clientId: undefined })
const emit = defineEmits<{
  created: [item: { id: string, label: string }]
  /** True while the "Add new" form is open, so a popover holding the picker can stay open. */
  adding: [on: boolean]
}>()

const { user } = useUserSession()
const canAdd = computed(() => !!user.value?.role && canAccess(user.value.role, props.kind === 'account' ? 'accounting' : 'practice'))

// Added here before the parent's list catches up, so the new pick shows its name.
const added = ref<Record<string, any>[]>([])
const all = computed(() => {
  const ids = new Set(props.items.map(i => i.id))
  return [...props.items, ...added.value.filter(a => !ids.has(a.id))]
})

const search = ref('')
const menuOpen = ref(false)
const createItem = computed(() => {
  if (!canAdd.value || all.value.some(i => sameLabel(search.value, i[props.labelKey]))) return false
  return { position: 'bottom', when: 'always' } as const
})

const WORD: Record<Kind, string> = { contact: 'contact', client: 'client', vendor: 'vendor', company: 'company', person: 'person', matter: 'matter', account: 'account' }
const typed = ref('')
const contactOpen = ref(false)
const matterOpen = ref(false)
const accountOpen = ref(false)
watch(() => contactOpen.value || matterOpen.value || accountOpen.value, on => emit('adding', on))

function start(text: string) {
  typed.value = text.trim()
  menuOpen.value = false
  if (props.kind === 'matter') matterOpen.value = true
  else if (props.kind === 'account') accountOpen.value = true
  else contactOpen.value = true
}

const contactType = computed(() => {
  if (props.kind === 'company') return 'company'
  if (props.kind === 'person') return 'person'
  return guessContactType(typed.value, props.kind === 'vendor' || props.kind === 'client' ? 'company' : 'person')
})

function picked(id: string, label: string) {
  added.value = [...added.value, { id, [props.labelKey]: label, label }]
  model.value = id
  search.value = ''
  emit('created', { id, label })
}

function contactSaved(c: { id: string, displayName: string }) {
  contactOpen.value = false
  picked(c.id, c.displayName)
}

const { options: matterOptions } = useMatterOptions()
function matterSaved(m: QuickMatter) {
  const label = matterLabel(m)
  // Every other matter picker in the app sees it too.
  if (matterOptions.value.length && !matterOptions.value.some(o => o.id === m.id)) {
    matterOptions.value = [...matterOptions.value, { id: m.id, label, number: m.number, clientId: m.clientId, clientName: m.clientName, title: m.title, closed: false }]
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true }))
  }
  picked(m.id, label)
}

function accountSaved(a: AccountRow) {
  picked(a.id, `${a.code} ${a.name}`)
}
</script>

<template>
  <USelectMenu
    v-bind="$attrs"
    v-model="model"
    v-model:search-term="search"
    v-model:open="menuOpen"
    :items="all"
    value-key="id"
    :label-key="labelKey"
    :create-item="createItem"
    @create="start"
  >
    <template #create-item-label="{ item }">
      <span class="flex items-center gap-1.5 text-primary">
        <UIcon name="i-lucide-plus" class="size-4 shrink-0" />
        <span class="truncate">Add new {{ WORD[kind] }} "{{ item }}"</span>
      </span>
    </template>
  </USelectMenu>

  <UModal
    v-if="kind !== 'matter' && kind !== 'account'"
    v-model:open="contactOpen"
    :title="`New ${WORD[kind]}`"
    description="Added to your contacts and chosen here."
  >
    <template #body>
      <ContactForm
        v-if="contactOpen"
        :default-type="contactType"
        :default-name="typed"
        :default-vendor="kind === 'vendor'"
        @saved="contactSaved"
        @cancel="contactOpen = false"
      />
    </template>
  </UModal>
  <QuickMatterModal v-else-if="kind === 'matter'" v-model:open="matterOpen" :text="typed" :client-id="clientId" @saved="matterSaved" />
  <AccountModal v-else v-model:open="accountOpen" :default-text="typed" :default-type="accountType" @saved="accountSaved" />
</template>
