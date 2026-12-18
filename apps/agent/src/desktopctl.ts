import {
  ACTIONS,
  type AgentMessage,
  FEATURE_DESK_STATE,
  FEATURE_LIVE,
  FEATURE_MONITORS,
  MAX_MONITORS,
  MAX_SCREEN_PARTS,
  type PhoneMessage,
  SCREEN_PART,
  toBase64Url,
} from '@copy-pasta/protocol'
import { DesktopError, type Geometry } from './desktop.ts'
import { createLive, type LinkSpeed } from './live.ts'
import { errorCode, type Logger } from './log.ts'
import { PathError } from './paths.ts'
import type { Laptop } from './system.ts'
import type { Timers } from './timers.ts'

type Handled = Extract<
  PhoneMessage,
  {
    t:
      | 'screen.get'
      | 'mon.get'
      | 'desk.get'
      | 'mon.shot'
      | 'live.start'
      | 'live.stop'
      | 'live.ack'
      | 'input.mouse'
      | 'input.click'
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
  timers: Timers
  // How fast the link to the phone is; the live view follows it. See live.ts.
  speed(): LinkSpeed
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
  timers,
  speed,
}: Deps): DesktopControl {
  let geometry: Geometry | undefined
  const live = createLive({
    desktop: () => laptop()?.desktop,
    timers,
    speed,
    allowed,
    post,
    adopt: (picture) => {
      geometry = picture
    },
    // One entry for the whole live view, written when it ends, with how long it ran. Not one per frame.
    ended: (seconds) => {
      log('live.ended', { seconds, ...who })
      audit(ACTIONS.screenViewed, `live ${seconds} s`)
    },
  })

  const fail = (re: string, code: string, message: string) =>
    post({ t: 'error', code, message, re })

  function listed(name: string): boolean {
    return laptop()?.features.includes(name) === true
  }

  async function screen(re: string, monitor?: number): Promise<void> {
    const desktop = laptop()?.desktop
    if (!desktop || !listed('screen')) return unsupported(re)
    try {
      const shot = await desktop.capture(monitor)
      if (!allowed()) return
      const parts = Math.ceil(shot.jpeg.length / SCREEN_PART)
      if (parts > MAX_SCREEN_PARTS) throw new DesktopError('failed')
      // Only the size and the bounds go to the phone; the area of a monitor stays here, to place the phone's taps.
      const { jpeg, area, ...sized } = shot
      geometry = area ? { ...sized, area } : sized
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

  // The monitor list and the live view are features of their own, and the desktop must have the methods.
  function can(feature: string, has: boolean): boolean {
    return has && listed('screen') && listed(feature)
  }

  async function monitors(re: string): Promise<void> {
    const desktop = laptop()?.desktop
    if (!desktop?.monitors || !can(FEATURE_MONITORS, true)) return unsupported(re)
    let list: Awaited<ReturnType<NonNullable<typeof desktop.monitors>>>
    try {
      list = await desktop.monitors()
    } catch (error) {
      return failed(re, error, 'monitors')
    }
    if (!allowed()) return
    return post({ t: 'mon.list', re, monitors: list.slice(0, MAX_MONITORS) })
  }

  async function shot(re: string, monitor: number | null): Promise<void> {
    if (!can(FEATURE_MONITORS, laptop()?.desktop?.monitors !== undefined)) return unsupported(re)
    return screen(re, monitor ?? undefined)
  }

  function start(re: string, monitor: number | null): Promise<void> {
    const desktop = laptop()?.desktop
    const here = can(FEATURE_LIVE, desktop?.watch !== undefined)
    if (!here || (monitor !== null && !can(FEATURE_MONITORS, desktop?.monitors !== undefined))) {
      return unsupported(re)
    }
    live.start(monitor ?? undefined)
    return post({ t: 'ok', re })
  }

  function stop(re: string): Promise<void> {
    live.stop()
    return post({ t: 'ok', re })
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
    const click = message.t === 'input.click' ? desktop.click : undefined
    if (message.t === 'input.click' && (!click || !listed('input.mods'))) {
      return unsupported(message.re)
    }
    try {
      if (message.t === 'input.click') await click?.call(desktop, message, geometry)
      else await desktop.act(message, geometry)
    } catch (error) {
      return failed(message.re, error, 'input')
    }
    log('input.done', { kind: message.t, ...who })
    if (message.t === 'input.text')
      audit(ACTIONS.textTyped, `${[...message.text].length} characters`)
    else if (message.t === 'input.keys') audit(ACTIONS.keysSent)
    else
      audit(
        ACTIONS.clickSent,
        message.t === 'input.mouse' || message.t === 'input.click'
          ? message.action
          : message.t.slice(6),
      )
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

  // Does not extend the unlock: the phone asks again by itself.
  async function state(re: string): Promise<void> {
    const ask = laptop()?.locked
    if (!ask || !listed(FEATURE_DESK_STATE)) return unsupported(re)
    const locked = await ask().catch(() => undefined)
    if (!allowed()) return
    if (locked === undefined) return fail(re, 'failed', 'the laptop could not say')
    return post({ t: 'desk.state', re, locked })
  }

  return {
    handle(message) {
      if (message.t === 'desk.get') return state(message.re)
      if (message.t === 'desk.unlock') return unlock(message.re)
      if (message.t === 'screen.get') return screen(message.re)
      if (message.t === 'mon.get') return monitors(message.re)
      if (message.t === 'mon.shot') return shot(message.re, message.monitor)
      if (message.t === 'live.start') return start(message.re, message.monitor)
      if (message.t === 'live.stop') return stop(message.re)
      if (message.t === 'live.ack') {
        live.ack(message.frame)
        return Promise.resolve()
      }
      if (message.t === 'open.path' || message.t === 'open.place') return open(message)
      return input(message)
    },
    forget() {
      geometry = undefined
      live.stop()
    },
  }
}
