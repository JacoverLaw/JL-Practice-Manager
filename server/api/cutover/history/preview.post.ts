import { z } from 'zod'
import { parseHistoryFile } from '#shared/historyPl'

const Body = z.object({ text: z.string().min(1).max(2_000_000) })

/** Reads an uploaded profit and loss file and says how each line would be saved. Changes nothing. */
export default defineEventHandler(async (event) => {
  await requireArea(event, 'settings')
  const { text } = await readValidatedBody(event, Body.parse)
  let file
  try {
    file = parseHistoryFile(text)
  }
  catch (e: any) {
    throw createError({ statusCode: 400, statusMessage: e?.message || 'The file could not be read.' })
  }
  if (!file.lines.length) throw createError({ statusCode: 400, statusMessage: 'No income or expense lines were found in the file.' })
  return await previewHistory(useDb(), file)
})
