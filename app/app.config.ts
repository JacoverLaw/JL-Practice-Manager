export default defineAppConfig({
  ui: {
    colors: { primary: 'orange', neutral: 'slate' },
    // One inset for every card, so headings line up with the rows under them.
    card: {
      slots: { header: 'px-4 py-3 sm:px-4', body: 'p-4 sm:p-4', footer: 'px-4 py-3 sm:px-4' }
    },
    table: {
      slots: { td: 'py-3' }
    },
    // The chosen tab is a raised tile. Solid orange is kept for a page's main action and the live timer.
    tabs: {
      compoundVariants: [{
        color: 'primary',
        variant: 'pill',
        class: { indicator: 'bg-default ring ring-accented', trigger: 'data-[state=active]:text-highlighted' }
      }]
    }
  }
})
