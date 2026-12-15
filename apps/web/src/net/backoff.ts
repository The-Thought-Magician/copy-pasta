const MAX_MS = 30_000

export function retryDelay(attempt: number, random: () => number): number {
  const ceiling = Math.min(MAX_MS, 1000 * 2 ** Math.min(attempt, 10))
  return Math.round(ceiling / 2 + (random() * ceiling) / 2)
}
