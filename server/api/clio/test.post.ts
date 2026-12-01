/** Asks Clio who we are signed in as, to prove the connection still works. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const me = await clioFetch<{ data: { name?: string, email?: string } }>('/users/who_am_i.json', { fields: 'id,name,email' })
  return { name: me.data.name ?? null }
})
