export function serial(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve()
  return (task) => {
    const next = tail.then(task)
    tail = next.catch(() => undefined)
    return next
  }
}
