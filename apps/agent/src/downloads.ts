import { createFolderFinder } from './knownfolder.ts'
import type { Run } from './run.ts'

export function createDownloadsFinder(
  run: Run,
  prefixes: readonly string[] = ['/mnt/'],
): () => Promise<string> {
  return createFolderFinder(run, 'Downloads', prefixes)
}
