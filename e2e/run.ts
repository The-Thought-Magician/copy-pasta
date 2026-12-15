import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { startChrome } from './lib/phone.ts'
import { stopAll } from './lib/procs.ts'
import { repo, scratch, shortLink } from './lib/stack.ts'
import { availableMb } from './lib/util.ts'
import { scenarioA } from './scenario-a.ts'
import { scenarioB } from './scenario-b.ts'

const MIN_MB = 3072
const only = process.argv[2]

function tmuxSocketFree(): void {
  const path = `/tmp/tmux-${process.getuid?.()}/copypasta`
  try {
    execFileSync('tmux', ['-L', 'copypasta', 'list-sessions'], { stdio: 'ignore' })
  } catch {
    return
  }
  throw new Error(`the tmux socket ${path} is in use; not touching it`)
}

async function main(): Promise<void> {
  const free = availableMb()
  if (free < MIN_MB) throw new Error(`only ${free} MB of memory is available, need ${MIN_MB}`)
  tmuxSocketFree()
  mkdirSync(scratch, { recursive: true })
  execFileSync('pnpm', ['--filter', '@copy-pasta/web', 'build'], { cwd: repo, stdio: 'inherit' })
  const chromeDir = join(scratch, 'chrome-base')
  rmSync(chromeDir, { recursive: true, force: true })
  mkdirSync(chromeDir, { recursive: true })
  const chromeLink = shortLink(chromeDir, 'chrome')
  const chrome = await startChrome(chromeLink)
  let low = free
  const sampler = setInterval(() => {
    low = Math.min(low, availableMb())
  }, 500)
  const started = Date.now()
  try {
    if (!only || only === 'a') {
      console.log('run A: the real laptop program')
      await scenarioA(chrome)
    }
    if (!only || only === 'b') {
      console.log('run B: the agent modules with a fake Windows')
      await scenarioB(chrome)
    }
  } finally {
    clearInterval(sampler)
    await chrome.close()
    await stopAll()
    rmSync(chromeLink, { force: true })
    rmSync(chromeDir, { recursive: true, force: true })
  }
  console.log(
    `done in ${Math.round((Date.now() - started) / 1000)} s, memory use peaked at ${free - low} MB`,
  )
}

const stopOnSignal = () => void stopAll().finally(() => process.exit(130))
process.once('SIGINT', stopOnSignal)
process.once('SIGTERM', stopOnSignal)
main().then(
  () => process.exit(0),
  async (error: unknown) => {
    console.error(error)
    await stopAll()
    process.exit(1)
  },
)
