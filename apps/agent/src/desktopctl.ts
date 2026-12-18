import {
  ACTIONS,
  type AgentMessage,
  MAX_SCREEN_PARTS,
  type PhoneMessage,
  SCREEN_PART,
  toBase64Url,
} from '@copy-pasta/protocol'
import { DesktopError, type Geometry } from './desktop.ts'
import { errorCode, type Logger } from './log.ts'
import { PathError } from './paths.ts'
import type { Laptop } from './system.ts'

type Handled = Extract<
  PhoneMessage,
  {
    t:
      | 'screen.get'
      | 'input.mouse'
      | 'input.drag'
      | 'input.scroll'
      | 'input.text'
      | 'input.keys'
      | 'open.path'
      | 'open.place'
      | 'desk.unlock'
  }
>

type Deps = {
  laptop(): Laptop | undefined
  allowed(): boolean
  // May this phone unlock the laptop? See mayUnlock in agent.ts.
  mayUnlock(): boolean
  post(message: AgentMessage): Promise<void>
  log: Logger
  who: Record<string, string>
  // The activity log gets the kind of action and a count or a name from a fixed list, never what was shown, typed or opened.
  audit(action: string, detail?: string): void
}

export type DesktopControl = {
  handle(message: Handled): Promise<void>
  // The phone locked: drop what the last picture told about the desktop.
  forget(): void
}

// Screen, input and open-path requests of one session. Nothing from the screen, the typed text,
// the keys or the path is ever logged: only that the kind of action happened.
export function createDesktopControl({
  laptop,
  allowed,
  mayUnlock,
  post,
  log,
  who,
  audit,
}: Deps): DesktopControl {
  let geometry: Geometry | undefined

  const fail = (re: string, code: string, message: string) =>
    post({ t: 'error', code, message, re })

  function listed(name: string): boolean {
    return laptop()?.features.includes(name) === true
  }

  async function screen(re: string): Promise<void> {
    const desktop = laptop()?.desktop
    if (!desktop || !listed('screen')) return unsupported(re)
    try {
      const shot = await desktop.capture()
      if (!allowed()) return
      const parts = Math.ceil(shot.jpeg.length / SCREEN_PART)
      if (parts > MAX_SCREEN_PARTS) throw new DesktopError('failed')
      const { jpeg, ...sized } = shot
      geometry = sized
      for (let index = 0; index < parts; index += 1) {
        const data = toBase64Url(jpeg.subarray(index * SCREEN_PART, (index + 1) * SCREEN_PART))
        await post({ t: 'screen.part', shot: re, index, data })
      }
      await post({ t: 'screen.image', re, parts, bytes: jpeg.length, ...sized })
      log('screen.sent', who)
      audit(ACTIONS.screenViewed)
    } catch (error) {
      return failed(re, error, 'screen')
    }
  }

  function unsupported(re: string): Promise<void> {
    return fail(re, 'unsupported', 'this laptop cannot do that')
  }

  function failed(re: string, error: unknown, what: string): Promise<void> {
    if (error instanceof DesktopError || error instanceof PathError) {
      return fail(re, error.code, error.message)
    }
    log(`${what}.failed`, { code: errorCode(error) })
    return fail(re, 'failed', 'The laptop could not do that.')
  }

  async function input(message: Extract<Handled, { t: `input.${string}` }>): Promise<void> {
    const desktop = laptop()?.desktop
    if (!desktop || !listed('input')) return unsupported(message.re)
    try {
      await desktop.act(message, geometry)
    } catch (error) {
      return failed(message.re, error, 'input')
    }
    log('input.done', { kind: message.t, ...who })
    if (message.t === 'input.text')
      audit(ACTIONS.textTyped, `${[...message.text].length} characters`)
    else if (message.t === 'input.keys') audit(ACTIONS.keysSent)
    else audit(ACTIONS.clickSent, message.t === 'input.mouse' ? message.action : message.t.slice(6))
    return post({ t: 'ok', re: message.re })
  }

  async function open(message: Extract<Handled, { t: `open.${string}` }>): Promise<void> {
    const paths = laptop()?.paths
    if (!paths || !listed('open.path')) return unsupported(message.re)
    try {
      if (message.t === 'open.path') await paths.open(message.path)
      else await paths.place(message.place)
    } catch (error) {
      return failed(message.re, error, 'path')
    }
    log('path.opened', who)
    audit(ACTIONS.pathOpened, message.t === 'open.place' ? message.place : '')
    return post({ t: 'ok', re: message.re })
  }

  // Types the stored PIN on the lock screen. The PIN is read and typed inside the helper: it is never
  // in this process, in a log or in a message, and the log says only that an unlock was asked for.
  async function unlock(re: string): Promise<void> {
    const current = laptop()
    await current?.refresh?.()
    if (!current?.unlock || !listed('unlock')) return unsupported(re)
    if (!mayUnlock()) return fail(re, 'forbidden', 'Only the owner device can unlock the laptop.')
    try {
      await current.unlock()
    } catch (error) {
      return failed(re, error, 'unlock')
    }
    log('unlock.done', who)
    audit(ACTIONS.laptopUnlocked)
    return post({ t: 'ok', re })
  }

  return {
    handle(message) {
      if (message.t === 'desk.unlock') return unlock(message.re)
      if (message.t === 'screen.get') return screen(message.re)
      if (message.t === 'open.path' || message.t === 'open.place') return open(message)
      return input(message)
    },
    forget() {
      geometry = undefined
    },
  }
}
