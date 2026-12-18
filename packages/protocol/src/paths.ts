export type PathsDeps = {
  // Sends a frame over the relay. A rejected promise is the caller's to handle.
  relay(frame: Uint8Array<ArrayBuffer>): void | Promise<void>
  // Receives every frame in counter order, once.
  deliver(frame: Uint8Array): void
  schedule(task: () => void, ms: number): () => void
  // The session cannot be repaired: end it and reconnect.
  failed(): void
}

export type Paths = {
  send(frame: Uint8Array<ArrayBuffer>): void | Promise<void>
  receive(bytes: Uint8Array): void
  // From now on frames may come over two paths, so they are put in order by counter.
  merge(): void
  // Sends over this function until it is undefined, which means the relay.
  useDirect(send: ((frame: Uint8Array<ArrayBuffer>) => void) | undefined): void
  active(): 'relay' | 'direct'
  // Called when a frame has been missing for a while: ask the other end to use the relay and resend.
  onStall(listener: () => void): void
  // The counter of the next frame this end expects.
  next(): bigint
  // Sends again over the relay what went over the direct path from `from` on.
  resend(from: bigint): void
  // Drops the kept frames: nobody can ask for them again.
  forget(): void
  close(): void
}

export const STALL_MS = 3000
export const FAIL_MS = 12_000
const RING_BYTES = 4 * 1024 * 1024
const MAX_HELD = 256
const MAX_HELD_BYTES = 8 * 1024 * 1024

// The counter of a data frame, or undefined for any other frame.
function counterOf(frame: Uint8Array): bigint | undefined {
  if (frame[0] !== 1 || frame.length < 9) return undefined
  return new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getBigUint64(1)
}

// Frames of one session may go over the relay or over a direct path, and the channel accepts only the next counter.
// The sender may switch at any frame; this puts what arrives back in order. Frames that went over the direct path are
// kept for a while so that they can be sent again over the relay if that path dies.
export function createPaths(deps: PathsDeps): Paths {
  let direct: ((frame: Uint8Array<ArrayBuffer>) => void) | undefined
  let merging = false
  let next = 0n
  const held = new Map<bigint, Uint8Array>()
  let heldBytes = 0
  let ring: { counter: bigint; frame: Uint8Array<ArrayBuffer> }[] = []
  let ringBytes = 0
  let lost = 0n
  let stalled: () => void = () => undefined
  let cancelStall: (() => void) | undefined
  let cancelFail: (() => void) | undefined

  function disarm(): void {
    cancelStall?.()
    cancelFail?.()
    cancelStall = undefined
    cancelFail = undefined
  }

  function arm(): void {
    disarm()
    cancelStall = deps.schedule(() => {
      stalled()
      cancelFail = deps.schedule(() => deps.failed(), FAIL_MS - STALL_MS)
    }, STALL_MS)
  }

  function accept(frame: Uint8Array): void {
    next += 1n
    deps.deliver(frame)
  }

  function drain(): void {
    for (let frame = held.get(next); frame; frame = held.get(next)) {
      held.delete(next)
      heldBytes -= frame.length
      accept(frame)
    }
    if (held.size === 0) disarm()
    else arm()
  }

  function forget(): void {
    ring = []
    ringBytes = 0
  }

  return {
    send(frame) {
      const counter = counterOf(frame)
      if (direct && counter !== undefined) {
        ring.push({ counter, frame })
        ringBytes += frame.length
        while (ringBytes > RING_BYTES) {
          const old = ring.shift() as (typeof ring)[number]
          ringBytes -= old.frame.length
          lost = old.counter + 1n
        }
        try {
          direct(frame)
          return
        } catch {
          // The relay carries it, and a copy that got through is dropped by its counter.
        }
      }
      return deps.relay(frame)
    },
    receive(bytes) {
      const counter = counterOf(bytes)
      if (counter === undefined) {
        deps.deliver(bytes)
        return
      }
      if (!merging) {
        next = counter + 1n
        deps.deliver(bytes)
        return
      }
      if (counter < next || held.has(counter)) return
      if (counter === next) {
        accept(bytes)
        drain()
        return
      }
      if (held.size >= MAX_HELD || heldBytes + bytes.length > MAX_HELD_BYTES) {
        deps.failed()
        return
      }
      held.set(counter, bytes)
      heldBytes += bytes.length
      if (!cancelStall && !cancelFail) arm()
    },
    merge() {
      merging = true
    },
    useDirect(send) {
      direct = send
    },
    active: () => (direct ? 'direct' : 'relay'),
    onStall(listener) {
      stalled = listener
    },
    next: () => next,
    resend(from) {
      if (from < lost) {
        deps.failed()
        return
      }
      for (const entry of ring) {
        if (entry.counter >= from) {
          Promise.resolve(deps.relay(entry.frame)).catch(() => undefined)
        }
      }
      // Whatever the other end asked for is on its way over the relay, so the same frames cannot be asked for again.
      forget()
    },
    forget,
    close() {
      disarm()
      held.clear()
      heldBytes = 0
      ring = []
      ringBytes = 0
    },
  }
}
