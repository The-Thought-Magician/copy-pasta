export type Job = { fn: () => void; ms: number; cancelled: boolean; done: boolean }

export class FakeScheduler {
  jobs: Job[] = []

  schedule = (fn: () => void, ms: number): (() => void) => {
    const job: Job = { fn, ms, cancelled: false, done: false }
    this.jobs.push(job)
    return () => {
      job.cancelled = true
    }
  }

  get pending(): Job[] {
    return this.jobs.filter((job) => !job.cancelled && !job.done)
  }

  fireMs(ms: number): void {
    const job = this.pending.find((candidate) => candidate.ms === ms)
    if (!job) throw new Error(`no job of ${ms} ms`)
    job.done = true
    job.fn()
  }

  fire(index = 0): number {
    const job = this.pending[index]
    if (!job) throw new Error('no job to fire')
    job.done = true
    job.fn()
    return job.ms
  }
}
