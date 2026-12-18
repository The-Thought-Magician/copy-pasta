import { describe, expect, it } from 'vitest'
import { FakeTimers } from '../test/fakes.ts'
import { DesktopError } from './desktop.ts'
import { createWorker, IDLE_MS, lineReader, makeSpawn, type Spawn } from './worker.ts'

class FakeChild {
  sent: string[] = []
  stops = 0
  kills = 0
  on: { line(text: string): void; exit(): void }
  constructor(on: { line(text: string): void; exit(): void }) {
    this.on = on
  }
  send = (line: string) => void this.sent.push(line)
  stop = () => {
    this.stops += 1
  }
  kill = () => {
    this.kills += 1
  }
}

function setup(options: { exe?: string | undefined; spawnFails?: boolean } = {}) {
  const timers = new FakeTimers()
  const children: FakeChild[] = []
  let installs = 0
  const spawn: Spawn = (_exe, on) => {
    if (options.spawnFails) throw new Error('no such file')
    const child = new FakeChild(on)
    children.push(child)
    return child
  }
  const worker = createWorker({
    install: async () => {
      installs += 1
      return 'exe' in options ? options.exe : '/mnt/c/worker.exe'
    },
    spawn,
    timers,
  })
  return { worker, timers, children, installs: () => installs }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('the worker client', () => {
  it('starts the worker on the first request and sends one line', async () => {
    const { worker, children } = setup()
    const answer = worker.call({ op: 'ping' })
    await flush()
    expect(children).toHaveLength(1)
    expect(children[0]?.sent).toEqual(['{"op":"ping"}'])
    children[0]?.on.line('{"ok":true}')
    expect(await answer).toEqual({ ok: true })
  })

  it('reuses the worker for the next request', async () => {
    const { worker, children, installs } = setup()
    const first = worker.call({ op: 'a' })
    await flush()
    children[0]?.on.line('1')
    await first
    const second = worker.call({ op: 'b' })
    await flush()
    children[0]?.on.line('2')
    expect(await second).toBe(2)
    expect(children).toHaveLength(1)
    expect(installs()).toBe(1)
  })

  it('sends one request at a time', async () => {
    const { worker, children } = setup()
    const first = worker.call({ op: 'a' })
    const second = worker.call({ op: 'b' })
    await flush()
    expect(children[0]?.sent).toEqual(['{"op":"a"}'])
    children[0]?.on.line('"one"')
    expect(await first).toBe('one')
    await flush()
    expect(children[0]?.sent).toEqual(['{"op":"a"}', '{"op":"b"}'])
    children[0]?.on.line('"two"')
    expect(await second).toBe('two')
  })

  it('quits the worker after five minutes without a request, and starts it again later', async () => {
    const { worker, children, timers } = setup()
    const first = worker.call({ op: 'a' })
    await flush()
    children[0]?.on.line('1')
    await first
    timers.advance(IDLE_MS - 1)
    expect(children[0]?.stops).toBe(0)
    timers.advance(1)
    expect(children[0]?.stops).toBe(1)
    children[0]?.on.exit()
    const second = worker.call({ op: 'b' })
    await flush()
    expect(children).toHaveLength(2)
    children[1]?.on.line('2')
    expect(await second).toBe(2)
  })

  it('counts the idle time from the last request', async () => {
    const { worker, children, timers } = setup()
    for (const n of [1, 2]) {
      const answer = worker.call({ op: 'a' })
      await flush()
      children[0]?.on.line(String(n))
      await answer
      timers.advance(IDLE_MS - 1000)
    }
    expect(children[0]?.stops).toBe(0)
    timers.advance(1000)
    expect(children[0]?.stops).toBe(1)
  })

  it('does not close a worker that is working', async () => {
    const { worker, children, timers } = setup()
    const first = worker.call({ op: 'a' }, 2 * IDLE_MS)
    await flush()
    timers.advance(IDLE_MS + 1)
    expect(children[0]?.stops).toBe(0)
    children[0]?.on.line('1')
    await first
  })

  it('closes on request', async () => {
    const { worker, children } = setup()
    const first = worker.call({ op: 'a' })
    await flush()
    children[0]?.on.line('1')
    await first
    worker.close()
    worker.close()
    expect(children[0]?.stops).toBe(1)
  })

  it('answers undefined, and does not try again for a while, when there is no worker program', async () => {
    const { worker, timers, installs } = setup({ exe: undefined })
    expect(await worker.call({ op: 'a' })).toBeUndefined()
    expect(await worker.call({ op: 'a' })).toBeUndefined()
    expect(installs()).toBe(1)
    timers.advance(5 * 60_000)
    expect(await worker.call({ op: 'a' })).toBeUndefined()
    expect(installs()).toBe(2)
  })

  it('answers undefined when the program will not start', async () => {
    const { worker } = setup({ spawnFails: true })
    expect(await worker.call({ op: 'a' })).toBeUndefined()
  })

  it('fails the request, and starts a new worker next time, when the worker dies', async () => {
    const { worker, children } = setup()
    const first = worker.call({ op: 'a' })
    await flush()
    children[0]?.on.exit()
    await expect(first).rejects.toEqual(expect.objectContaining({ code: 'failed' }))
    const second = worker.call({ op: 'b' })
    await flush()
    expect(children).toHaveLength(2)
    children[1]?.on.line('2')
    expect(await second).toBe(2)
  })

  it('ignores an exit of a worker that was replaced and a line nobody waits for', async () => {
    const { worker, children } = setup()
    const first = worker.call({ op: 'a' })
    await flush()
    children[0]?.on.line('1')
    await first
    children[0]?.on.line('stray')
    children[0]?.on.exit()
    children[0]?.on.exit()
  })

  it('kills a worker that does not answer in time', async () => {
    const { worker, children, timers } = setup()
    const first = worker.call({ op: 'a' }, 1000)
    await flush()
    timers.advance(1000)
    await expect(first).rejects.toBeInstanceOf(DesktopError)
    expect(children[0]?.kills).toBe(1)
    children[0]?.on.exit()
    const second = worker.call({ op: 'b' })
    await flush()
    expect(children).toHaveLength(2)
    children[1]?.on.line('2')
    expect(await second).toBe(2)
  })

  it('fails a reply that is not JSON', async () => {
    const { worker, children } = setup()
    const first = worker.call({ op: 'a' })
    await flush()
    children[0]?.on.line('not json')
    await expect(first).rejects.toEqual(expect.objectContaining({ code: 'failed' }))
  })
})

describe('lineReader', () => {
  it('joins lines across chunks and strips the carriage return', () => {
    const lines: string[] = []
    const read = lineReader((text) => lines.push(text))
    read(Buffer.from('ab'))
    read(Buffer.from('c\r\nde'))
    read(Buffer.from('f\n\ng'))
    expect(lines).toEqual(['abc', 'def', ''])
  })

  it('drops a line that is too long and carries on with the next', () => {
    const lines: string[] = []
    const read = lineReader((text) => lines.push(text))
    const big = Buffer.alloc(1_000_000, 97)
    read(big)
    read(big)
    read(big)
    read(Buffer.from('tail\nnext\n'))
    expect(lines).toEqual(['next'])
  })

  it('does not count what it has already emitted', () => {
    const lines: string[] = []
    const read = lineReader((text) => lines.push(text))
    const big = Buffer.concat([Buffer.alloc(1_000_000, 98), Buffer.from('\n')])
    read(big)
    read(big)
    expect(lines.map((line) => line.length)).toEqual([1_000_000, 1_000_000])
  })
})

describe('a real child process', () => {
  // A stand-in worker: it answers each line with its length and quits when its input closes.
  const script =
    "process.stdin.setEncoding('utf8');let b='';process.stdin.on('data',d=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const l=b.slice(0,i);b=b.slice(i+1);process.stdout.write(JSON.stringify({n:l.length})+'\\n')}});process.stdin.on('end',()=>process.exit(0))"

  it('speaks the line protocol and quits when its input closes', async () => {
    const timers = new FakeTimers()
    const worker = createWorker({
      install: async () => process.execPath,
      spawn: makeSpawn(process.cwd(), ['-e', script]),
      timers,
    })
    expect(await worker.call({ op: 'ping' })).toEqual({ n: 13 })
    expect(await worker.call({ op: 'ping' })).toEqual({ n: 13 })
    timers.advance(IDLE_MS)
    const again = await worker.call({ op: 'x' })
    expect(again).toEqual({ n: 10 })
    worker.close()
  })

  it('reports a program that does not exist as an exit', async () => {
    const timers = new FakeTimers()
    const worker = createWorker({
      install: async () => '/no/such/program',
      spawn: makeSpawn(process.cwd()),
      timers,
    })
    await expect(worker.call({ op: 'ping' })).rejects.toBeInstanceOf(DesktopError)
  })

  it('treats a write to a worker that has already gone as an exit, not a crash', async () => {
    let exited = false
    const child = makeSpawn(process.cwd(), ['-e', '0'])(process.execPath, {
      line: () => undefined,
      exit: () => {
        exited = true
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(exited).toBe(true)
    child.send('late')
    child.stop()
    await new Promise((resolve) => setTimeout(resolve, 100))
  })

  it('can be killed', async () => {
    const lines: string[] = []
    let exited = false
    const child = makeSpawn(process.cwd(), ['-e', 'setInterval(()=>{},1000)'])(process.execPath, {
      line: (text) => lines.push(text),
      exit: () => {
        exited = true
      },
    })
    child.kill()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(exited).toBe(true)
  })
})
