/** The engagement letter templates, and whether Drive can be written to. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'practice')
  const db = useDb()
  const { secrets } = await loadGoogle(db)
  const s = await loadLetterSettings(db)
  return {
    canWrite: googleHasDrive(secrets),
    templates: s.templates.map(t => ({ ...t, url: docUrl(t.id) })),
    prospectsFolderUrl: s.prospectsFolderId ? folderUrl(s.prospectsFolderId) : null
  }
})
