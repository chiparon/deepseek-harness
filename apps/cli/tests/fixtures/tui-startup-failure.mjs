const WAIT_LIMIT_MS = 10_000

/** Fail one sibling only after the TUI has put stdin into raw mode. */
export function apply(ctx) {
  const deadline = Date.now() + WAIT_LIMIT_MS
  let timer
  const poll = () => {
    if (process.stdin.isRaw === true) {
      process.stdout.write('TUI_STARTUP_FAILURE_AFTER_RAW\n')
      void Promise.reject(new Error('TUI_STARTUP_FAILURE_FIXTURE'))
      return
    }
    if (Date.now() >= deadline) {
      void Promise.reject(new Error('TUI_STARTUP_FAILURE_FIXTURE never observed raw mode'))
      return
    }
    timer = setTimeout(poll, 10)
  }
  timer = setTimeout(poll, 10)
  ctx.effect(() => () => {
    clearTimeout(timer)
  }, 'TUI startup failure fixture')
}
