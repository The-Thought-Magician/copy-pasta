export type Viewport = {
  height(): number
  subscribe(listener: () => void): () => void
}

type Win = EventTarget & {
  innerHeight: number
  visualViewport: (EventTarget & { height: number }) | null
}

export function browserViewport(win: Win): Viewport {
  return {
    height: () => win.visualViewport?.height ?? win.innerHeight,
    subscribe(listener) {
      win.addEventListener('resize', listener)
      win.addEventListener('orientationchange', listener)
      win.visualViewport?.addEventListener('resize', listener)
      return () => {
        win.removeEventListener('resize', listener)
        win.removeEventListener('orientationchange', listener)
        win.visualViewport?.removeEventListener('resize', listener)
      }
    },
  }
}
