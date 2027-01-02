import type { TableColumn } from '@nuxt/ui'

/** A DataTable column: a table column plus how it behaves in the list. */
export type DataColumn<T> = TableColumn<T> & {
  /** Name in the Columns menu when the heading is not text. */
  label?: string
  sortable?: boolean
  /** Cannot be hidden or resized. */
  fixed?: boolean
  /** Long text: takes a second line when the list is short of room, instead of pushing other columns out of view. */
  wrap?: boolean
  /** Off until switched on in the Columns menu. */
  hidden?: boolean
}
