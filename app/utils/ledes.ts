/** Asks for the LEDES file of these invoices and saves it like any download. Throws with the reason when none can be made. */
export async function downloadLedes(invoiceIds: string[]) {
  const file = await $fetch('/api/ledes/export', { method: 'POST', body: { invoiceIds } })
  const url = URL.createObjectURL(new Blob([file.content], { type: 'text/plain' }))
  const a = document.createElement('a')
  a.href = url
  a.download = file.filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return file
}
