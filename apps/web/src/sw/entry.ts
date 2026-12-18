import { openShareStore } from '../share.ts'
import { installWorker, type WorkerScope } from './worker.ts'

declare const __BUILD_ID__: string
declare const __SHELL__: string[]

installWorker(self as unknown as WorkerScope, {
  version: __BUILD_ID__,
  shell: __SHELL__,
  shares: openShareStore(indexedDB),
  now: Date.now,
})
