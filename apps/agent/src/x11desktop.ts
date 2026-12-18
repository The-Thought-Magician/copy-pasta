import {
  type Action,
  checkShot,
  type Desktop,
  DesktopError,
  type Geometry,
  MAX_JPEG,
} from './desktop.ts'
import type { Run } from './run.ts'
import { dragSteps, linuxLocked, pictureSize, pointOf, QUALITIES, TOOL_MS } from './unixshot.ts'

type X11Deps = { run: Run; env: NodeJS.ProcessEnv; uid: number }

const KEYSYMS: Record<string, string> = {
  enter: 'Return',
  esc: 'Escape',
  tab: 'Tab',
  space: 'space',
  backspace: 'BackSpace',
  delete: 'Delete',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  home: 'Home',
  end: 'End',
  pageup: 'Prior',
  pagedown: 'Next',
  win: 'Super_L',
  ctrl: 'Control_L',
  alt: 'Alt_L',
  shift: 'Shift_L',
}

const keysym = (name: string) => KEYSYMS[name] ?? (/^f\d+$/.test(name) ? name.toUpperCase() : name)

// One xdotool call per action. Received text is one argument after `--`, never part of a command line.
export function x11Args(action: Action, geometry: Geometry | undefined): string[] {
  switch (action.t) {
    case 'input.mouse': {
      const [x, y] = pointOf(action.x, action.y, geometry).map(String) as [string, string]
      if (action.action === 'move') return ['mousemove', x, y]
      const click = action.action === 'double' ? ['--repeat', '2', '--delay', '60'] : []
      return ['mousemove', x, y, 'click', ...click, action.action === 'right' ? '3' : '1']
    }
    case 'input.drag': {
      const from = pointOf(action.x, action.y, geometry)
      const to = pointOf(action.toX, action.toY, geometry)
      const moves = dragSteps(from, to, 8).flatMap(([x, y]) => [
        'mousemove',
        String(x),
        String(y),
        'sleep',
        '0.015',
      ])
      return [
        'mousemove',
        String(from[0]),
        String(from[1]),
        'mousedown',
        '1',
        'sleep',
        '0.06',
        ...moves,
        'mouseup',
        '1',
      ]
    }
    case 'input.scroll': {
      const [x, y] = pointOf(action.x, action.y, geometry)
      const button = action.steps > 0 ? '4' : '5'
      return [
        'mousemove',
        String(x),
        String(y),
        'click',
        '--repeat',
        String(Math.abs(action.steps)),
        button,
      ]
    }
    case 'input.text':
      return ['type', '--', action.text.replace(/\r/g, '')]
    case 'input.keys':
      return ['key', '--', [...action.mods, action.key].map(keysym).join('+')]
  }
}

// X11 with xdotool for the pointer and keys, and ImageMagick `import` for the picture.
export function createX11Desktop({ run, env, uid }: X11Deps): Desktop {
  const opts = { env, timeoutMs: TOOL_MS }

  async function unlocked(): Promise<void> {
    if (await linuxLocked(run, uid, env)) throw new DesktopError('desktop_locked')
  }

  return {
    async capture() {
      await unlocked()
      const found = await run('xdotool', ['getdisplaygeometry'], opts)
      const size = /^(\d{1,6}) (\d{1,6})$/.exec(found.stdout.trim())
      if (found.code !== 0 || !size) throw new DesktopError('failed')
      const desktopWidth = Number(size[1])
      const desktopHeight = Number(size[2])
      const { width, height } = pictureSize(desktopWidth, desktopHeight)
      let jpeg = Buffer.alloc(0)
      for (const quality of QUALITIES) {
        const result = await run(
          'import',
          [
            '-window',
            'root',
            '-resize',
            `${width}x${height}!`,
            '-quality',
            String(quality),
            'jpeg:-',
          ],
          { ...opts, binary: true, maxOutput: MAX_JPEG + 1 },
        )
        if (result.code !== 0) throw new DesktopError('failed')
        jpeg = Buffer.from(result.stdout, 'latin1')
        if (jpeg.length <= MAX_JPEG) break
      }
      return checkShot({ width, height, left: 0, top: 0, desktopWidth, desktopHeight }, jpeg)
    },
    async act(action, geometry) {
      const args = x11Args(action, geometry)
      await unlocked()
      const result = await run('xdotool', args, opts)
      if (result.code !== 0) throw new DesktopError('failed')
    },
  }
}
