import { installNotifications, type NotifyScope } from './notify.ts'
import { installWorker, type WorkerScope } from './worker.ts'

declare const __BUILD_ID__: string
declare const __SHELL__: string[]

installWorker(self as unknown as WorkerScope, { version: __BUILD_ID__, shell: __SHELL__ })
installNotifications(self as unknown as NotifyScope)
