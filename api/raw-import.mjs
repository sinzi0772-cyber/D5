import { handleRawImport } from '../server/generated/raw-import.mjs'

export function POST(request) {
  return handleRawImport(request)
}
