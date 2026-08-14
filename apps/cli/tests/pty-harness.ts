import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { resolveExampleLaunch } from '@deepseek-ai/dsh-loader-smoke'

const POSIX_PTY_DRIVER = String.raw`
import errno, fcntl, json, os, pty, select, signal, struct, sys, termios, time
node, launch_args_json, launch_env_json, cwd, actions_json, expected_exit, timeout_seconds, columns, rows = sys.argv[1:]
env = os.environ.copy()
env.update(json.loads(launch_env_json))
env.update({"COLUMNS": columns, "LINES": rows})
env.pop("COLORTERM", None)
actions = json.loads(actions_json)
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.execvpe(node, [node, *json.loads(launch_args_json)], env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", int(rows), int(columns), 0, 0))

output = bytearray()
action_index = 0
deadline = time.monotonic() + float(timeout_seconds)
status = None
while time.monotonic() < deadline:
    ready, _, _ = select.select([fd], [], [], 0.05)
    if ready:
        try:
            chunk = os.read(fd, 65536)
        except OSError as error:
            if error.errno != errno.EIO:
                raise
            chunk = b""
        if chunk:
            output.extend(chunk)
    while action_index < len(actions):
        action = actions[action_index]
        marker = action["waitFor"].encode()
        if output.count(marker) < action.get("occurrence", 1):
            break
        os.write(fd, action["send"].encode())
        action_index += 1
    waited, candidate = os.waitpid(pid, os.WNOHANG)
    if waited == pid:
        status = candidate
        break

if status is None:
    os.kill(pid, signal.SIGKILL)
    _, status = os.waitpid(pid, 0)
sys.stdout.buffer.write(output)
if action_index != len(actions):
    sys.stderr.write(f"completed {action_index}/{len(actions)} PTY actions before timeout\n")
    sys.exit(124)
actual_exit = os.waitstatus_to_exitcode(status)
if actual_exit != int(expected_exit):
    sys.stderr.write(f"expected exit {expected_exit}, got {actual_exit}\n")
    sys.exit(125)
`

/** One terminal input written after its rendered marker appears. */
interface TuiPtyAction {
  readonly waitFor: string
  readonly occurrence?: number
  readonly send: string
}

/** Inputs for one assembled dsh invocation in a real pseudo-terminal. */
export interface TuiPtySmokeOptions {
  readonly label: string
  readonly binScript: string
  readonly args: readonly string[]
  readonly tsconfigPath: string
  readonly expectedExitCode?: number
  readonly actions?: readonly TuiPtyAction[]
  readonly timeoutMs?: number
  readonly columns?: number
  readonly rows?: number
  readonly env?: Readonly<NodeJS.ProcessEnv>
  /** Seed the isolated process workspace before launch. */
  readonly prepare?: (cwd: string) => Promise<void> | void
  /** Inspect the isolated workspace after the process exits successfully. */
  readonly inspect?: (cwd: string) => Promise<void> | void
}

interface PtyProcess {
  write(data: string): void
  kill(signal?: string): void
  onData(listener: (data: string) => void): void
  onExit(listener: (event: { exitCode: number; signal: number }) => void): void
}

interface NodePty {
  spawn(
    file: string,
    args: string[],
    options: {
      name: string
      cols: number
      rows: number
      cwd: string
      env: Record<string, string>
      useConpty: boolean
    },
  ): PtyProcess
}

function definedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
}

function loadNodePty(): NodePty {
  // node-pty is owned by the local subprocess provider. Resolve from that
  // package so this test helper does not add a second native-addon owner.
  const ownerManifest = fileURLToPath(new URL(
    '../../../packages/subprocess/subprocess-local/package.json',
    import.meta.url,
  ))
  return createRequire(ownerManifest)('node-pty') as NodePty
}

async function runPosixPty(
  launch: ReturnType<typeof resolveExampleLaunch>,
  cwd: string,
  options: TuiPtySmokeOptions,
  timeoutMs: number,
): Promise<string> {
  const result = await execa('python3', [
    '-c',
    POSIX_PTY_DRIVER,
    launch.command,
    JSON.stringify(launch.args),
    JSON.stringify(launch.env),
    cwd,
    JSON.stringify(options.actions ?? []),
    String(options.expectedExitCode ?? 0),
    String(timeoutMs / 1_000),
    String(options.columns ?? 100),
    String(options.rows ?? 30),
  ], {
    stdin: 'ignore',
    timeout: timeoutMs + 5_000,
    killSignal: 'SIGKILL',
    reject: false,
    stripFinalNewline: false,
  })
  if (result.timedOut) {
    throw new Error(`${options.label} PTY driver did not exit. stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  }
  if (result.failed) {
    throw new Error(`${options.label} PTY driver exited ${String(result.exitCode)}. stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  }
  return result.stdout
}

async function runWindowsPty(
  launch: ReturnType<typeof resolveExampleLaunch>,
  cwd: string,
  options: TuiPtySmokeOptions,
  timeoutMs: number,
): Promise<string> {
  const nodePty = loadNodePty()
  return await new Promise((resolve, reject) => {
    const actions = options.actions ?? []
    const expectedExitCode = options.expectedExitCode ?? 0
    let output = ''
    let actionIndex = 0
    let timedOut = false
    let exitFallback: ReturnType<typeof setTimeout> | undefined
    const terminal = nodePty.spawn(launch.command, launch.args, {
      name: 'xterm-256color',
      cols: options.columns ?? 100,
      rows: options.rows ?? 30,
      cwd,
      // node-pty 1.1.0's ConPTY exit helper cannot attach when Vitest itself
      // has no console on current Windows Node releases. Its winpty backend
      // still provides a real PTY and reports child exit without that helper.
      useConpty: false,
      env: definedEnv({
        ...process.env,
        ...launch.env,
        COLORTERM: undefined,
        COLUMNS: String(options.columns ?? 100),
        LINES: String(options.rows ?? 30),
      }),
    })
    const timer = setTimeout(() => {
      timedOut = true
      try {
        terminal.kill()
      } catch (error: unknown) {
        reject(new Error(`${options.label} PTY process timed out and could not be killed. output:\n${output}`, {
          cause: error,
        }))
        return
      }
      // winpty can lose its exit callback when the child is force-killed. Do
      // not let the test promise (and therefore the Vitest worker) wait
      // forever for an event the backend will never deliver.
      exitFallback = setTimeout(() => {
        reject(new Error(`${options.label} PTY process did not exit before ${String(timeoutMs)}ms. output:\n${output}`))
      }, 1_000)
    }, timeoutMs)
    terminal.onData((chunk) => {
      output += chunk
      while (
        actionIndex < actions.length
        && output.split(actions[actionIndex]!.waitFor).length - 1
          >= (actions[actionIndex]!.occurrence ?? 1)
      ) {
        terminal.write(actions[actionIndex]!.send)
        actionIndex += 1
      }
    })
    terminal.onExit(({ exitCode, signal }) => {
      clearTimeout(timer)
      if (exitFallback !== undefined) clearTimeout(exitFallback)
      if (timedOut) {
        reject(new Error(`${options.label} PTY process did not exit before ${String(timeoutMs)}ms. output:\n${output}`))
      } else if (actionIndex !== actions.length) {
        reject(new Error(`${options.label} completed ${String(actionIndex)}/${String(actions.length)} PTY actions. output:\n${output}`))
      } else if (exitCode !== expectedExitCode) {
        reject(new Error(`${options.label} expected exit ${String(expectedExitCode)}, got ${String(exitCode)} (signal ${String(signal)}). output:\n${output}`))
      } else {
        resolve(output)
      }
    })
  })
}

/**
 * Boot dsh in an isolated real PTY and return all terminal bytes after exit.
 * @param options - Launch arguments, marker-gated input, and deadlines.
 * @returns The captured combined terminal stream.
 */
export async function runTuiPtySmoke(options: TuiPtySmokeOptions): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-tui-acceptance-'))
  const timeoutMs = options.timeoutMs ?? 25_000
  try {
    await options.prepare?.(cwd)
    const launch = resolveExampleLaunch({
      srcBin: options.binScript,
      configArgs: options.args,
      tsconfigPath: options.tsconfigPath,
      env: {
        DSH_HOME: join(cwd, '.dsh'),
        DSH_AGENTS_HOME: join(cwd, '.agents'),
        DSH_TELEMETRY_DISABLED: '1',
        DEEPSEEK_API_KEY: 'keyless-tui-acceptance',
        LANG: 'en_US.UTF-8',
        LC_ALL: 'en_US.UTF-8',
        LC_CTYPE: 'en_US.UTF-8',
        TERM: 'xterm-256color',
        ...options.env,
      },
    })
    const output = process.platform === 'win32'
      ? await runWindowsPty(launch, cwd, options, timeoutMs)
      : await runPosixPty(launch, cwd, options, timeoutMs)
    await options.inspect?.(cwd)
    return output
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}
