import { PayrollPreviewInput } from '#shared/payroll'

/** Reads a payroll report downloaded from Gusto and shows the runs in it, without saving anything. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'accounting')
  const input = await readValidatedBody(event, PayrollPreviewInput.parse)
  return await previewGustoFile(useDb(), input.text)
})
