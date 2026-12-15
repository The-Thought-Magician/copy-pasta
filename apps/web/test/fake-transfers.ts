import { vi } from 'vitest'
import type { Transfers, TransferView } from '../src/net/transfers.ts'

export function fakeTransfers(initial: TransferView[] = []) {
  let items = initial
  const listeners = new Set<() => void>()
  const transfers: Transfers = {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => items,
    sendFile: vi.fn(async () => {}),
    accept: vi.fn(),
    decline: vi.fn(),
    cancel: vi.fn(),
    handle: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  }
  return {
    transfers,
    set(next: TransferView[]) {
      items = next
      for (const listener of listeners) listener()
    },
  }
}
