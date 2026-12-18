export const MODS = ['ctrl', 'alt', 'shift', 'win'] as const
export type Mod = (typeof MODS)[number]

// off, on for the next key only, or kept on until it is tapped again.
export type Hold = 'off' | 'once' | 'locked'
export type ModState = { hold: Hold; at: number }
export type Held = Record<Mod, ModState>

// A second tap this soon after the first locks the modifier.
export const LOCK_WINDOW_MS = 400

export const OFF: ModState = { hold: 'off', at: 0 }
export const NONE_HELD: Held = { ctrl: OFF, alt: OFF, shift: OFF, win: OFF }

function tapped(state: ModState, now: number): ModState {
  if (state.hold === 'off') return { hold: 'once', at: now }
  if (state.hold === 'once' && now - state.at <= LOCK_WINDOW_MS) return { hold: 'locked', at: now }
  return OFF
}

// A tap on a modifier key: off, then once, then locked when tapped twice quickly, then off again.
export function tap(held: Held, mod: Mod, now: number): Held {
  return { ...held, [mod]: tapped(held[mod], now) }
}

// A key went out: what was on for one key is off, what was locked stays.
export function spend(held: Held): Held {
  const next = { ...held }
  for (const mod of MODS) if (held[mod].hold === 'once') next[mod] = OFF
  return next
}

// The modifiers that are on, in a fixed order.
export function active(held: Held): Mod[] {
  return MODS.filter((mod) => held[mod].hold !== 'off')
}

export const anyHeld = (held: Held): boolean => active(held).length > 0
