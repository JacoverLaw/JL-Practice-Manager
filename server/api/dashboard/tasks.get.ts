/** Notion tasks due in the next week, or overdue, for the dashboard. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  return await notionTasksWidget(useDb(), firmToday())
})
