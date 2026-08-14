import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execa } from 'execa'
import { createMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { resolveExampleLaunch } from '@deepseek-ai/dsh-loader-smoke'
import {
  packChunkRuns,
  SESSION_FORMAT_VERSION,
  SessionId,
  type SessionEvent,
  type SessionHeader,
} from '@deepseek-ai/dsh-session'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { logPath, toHeaderLine } from '../../../packages/session/session-persistence-jsonl/src/format.ts'
import { runTuiPtySmoke } from './pty-harness.ts'

const dshBinScript = fileURLToPath(new URL('../src/bin.ts', import.meta.url))
const startupFailurePlugin = fileURLToPath(new URL('./fixtures/tui-startup-failure.mjs', import.meta.url))
const scriptedAdapterPlugin = fileURLToPath(new URL('./fixtures/tui-scripted-llm.ts', import.meta.url))
const sourceAcceptancePatch = fileURLToPath(new URL(
  './fixtures/tui-source-acceptance.cordis.yml',
  import.meta.url,
))
const tsconfigPath = fileURLToPath(new URL('../../../tsconfig.json', import.meta.url))
const PROCESS_TIMEOUT_MS = 40_000
const TEST_TIMEOUT_MS = PROCESS_TIMEOUT_MS + 10_000
let sharedStateRoot: string
let startupFailurePatch: string
let scriptedAdapterPatch: string

beforeAll(async () => {
  sharedStateRoot = await mkdtemp(join(tmpdir(), 'dsh-tui-acceptance-state-'))
  startupFailurePatch = join(sharedStateRoot, 'startup-failure.cordis.yml')
  await writeFile(startupFailurePatch, [
    '- insert:',
    '    - id: tui-startup-failure-fixture',
    `      name: ${JSON.stringify(pathToFileURL(startupFailurePlugin).href)}`,
    '',
  ].join('\n'))
  scriptedAdapterPatch = join(sharedStateRoot, 'scripted-adapter.cordis.yml')
  await writeFile(scriptedAdapterPatch, [
    '- id: llm-deepseek',
    '  disabled: true',
    '- insert:',
    '    - id: tui-scripted-llm',
    `      name: ${JSON.stringify(pathToFileURL(scriptedAdapterPlugin).href)}`,
    '- id: agent-default-model',
    '  config:',
    '    provider: tui-scripted',
    '    model: tui-scripted-model',
    '- id: system-prompt',
    '  config:',
    "    persona: 'CLI TUI acceptance model {{model}}.'",
    '- id: session-persistence-jsonl',
    '  config:',
    "    root: './.sessions'",
    '    compression: none',
    '- id: session-query-sqlite',
    '  config:',
    "    path: './.sessions/session-query.db'",
    '    openAt: never',
    '- id: session-title-llm',
    '  disabled: true',
    '- id: tui',
    '  config:',
    '    resume: !!js ctx.tuiStartup.resume',
    "    welcome: 'scripted TUI ready.'",
    '    theme:',
    '      color: false',
    '      truecolor: false',
    '',
  ].join('\n'))
})

afterAll(async () => {
  await rm(sharedStateRoot, { recursive: true, force: true })
})

function tuiArgs(appArgs: readonly string[] = [], patches: readonly string[] = []): string[] {
  return [
    '--profile',
    'tui',
    ...process.env.DSH_EXAMPLE_MODE === 'lib' ? [] : ['--patch', sourceAcceptancePatch],
    ...patches.flatMap(path => ['--patch', path]),
    ...appArgs,
  ]
}

interface DshResult {
  readonly code: number | undefined
  readonly stdout: string
  readonly stderr: string
}

async function runDsh(args: readonly string[]): Promise<DshResult> {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-tui-non-tty-'))
  try {
    const launch = resolveExampleLaunch({
      srcBin: dshBinScript,
      configArgs: args,
      tsconfigPath,
      env: {
        DSH_HOME: join(sharedStateRoot, '.dsh'),
        DSH_AGENTS_HOME: join(sharedStateRoot, '.agents'),
        DSH_TELEMETRY_DISABLED: '1',
        DEEPSEEK_API_KEY: 'keyless-tui-acceptance',
      },
    })
    const result = await execa(launch.command, launch.args, {
      cwd,
      env: launch.env,
      input: '',
      timeout: PROCESS_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      reject: false,
      stripFinalNewline: false,
    })
    if (result.timedOut) {
      throw new Error(`dsh ${args.join(' ')} did not exit within ${String(PROCESS_TIMEOUT_MS)}ms. stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
    }
    return { code: result.exitCode, stdout: result.stdout, stderr: result.stderr }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

function expectTerminalRestored(output: string): void {
  if (process.platform === 'win32') {
    // winpty consumes bracketed-paste mode controls itself. The final visible
    // lifecycle byte is ProcessTerminal.stop() restoring the cursor.
    expect(output).toContain('\u001B[?25l')
    expect(output.lastIndexOf('\u001B[?25h')).toBeGreaterThan(output.lastIndexOf('\u001B[?25l'))
    return
  }
  expect(output).toContain('\u001B[?2004h')
  expect(output).toContain('\u001B[?2004l')
  expect(output.indexOf('\u001B[?2004l')).toBeGreaterThan(output.indexOf('\u001B[?2004h'))
}

async function seedResumeSession(cwd: string): Promise<void> {
  const sessionCwd = realpathSync.native(cwd)
  const id = SessionId('resume-target')
  const createdAt = Date.now() + 60_000
  const header: SessionHeader = {
    version: SESSION_FORMAT_VERSION,
    id,
    createdAt,
    cwd: sessionCwd,
  }
  const events: SessionEvent[] = [
    { type: 'turn/start', seq: 0, time: createdAt + 1, data: { turn: 1 } },
    {
      type: 'user/message',
      seq: 1,
      time: createdAt + 2,
      data: createUserMessage({
        content: [{ type: 'text', text: 'Persisted resume prompt.' }],
        source: { kind: 'user' },
      }),
      surfaceOp: 'append',
    },
    { type: 'step/start', seq: 2, time: createdAt + 3, data: { turn: 1, step: 1 } },
    {
      type: 'request/header',
      seq: 3,
      time: createdAt + 4,
      data: {
        header: { config: { provider: 'tui-scripted', model: 'tui-scripted-model' } },
        reason: 'initial',
      },
    },
    {
      type: 'assistant/message',
      seq: 4,
      time: createdAt + 5,
      data: {
        turn: 1,
        step: 1,
        message: createMessage({
          role: 'assistant',
          content: [{ type: 'text', text: 'Persisted resume answer.' }],
          source: {
            kind: 'model',
            provider: 'tui-scripted',
            model: 'tui-scripted-model',
          },
        }),
      },
      surfaceOp: 'append',
    },
    { type: 'step/end', seq: 5, time: createdAt + 6, data: { turn: 1, step: 1 } },
    {
      type: 'turn/end',
      seq: 6,
      time: createdAt + 7,
      data: { turn: 1, reason: { kind: 'completed' } },
    },
    {
      type: 'session/title',
      seq: 7,
      time: createdAt + 8,
      data: {
        title: 'Resume target transcript',
        messageSeqs: [1],
        source: { kind: 'fallback' },
      },
    },
  ]
  const file = logPath(join(cwd, '.sessions'), sessionCwd, id, 'none')
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, [
    JSON.stringify(toHeaderLine(header)),
    ...packChunkRuns(events).map(record => JSON.stringify(record)),
    '',
  ].join('\n'))
}

describe('assembled dsh TUI profile acceptance', () => {
  it('prints app help without acquiring a non-TTY terminal', async () => {
    const result = await runDsh(tuiArgs(['--help']))

    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout).toContain('Usage: dsh --profile tui')
    expect(result.stdout).toContain('--resume <session>')
    expect(result.stderr).toBe('')
    expect(result.stdout).not.toContain('both stdin and stdout must be TTYs')
    expect(result.stdout).not.toContain('\u001B[?2004h')
  }, TEST_TIMEOUT_MS)

  it('rejects interactive startup when stdin and stdout are not TTYs', async () => {
    const result = await runDsh(tuiArgs())

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('both stdin and stdout must be TTYs')
    expect(result.stdout).not.toContain('\u001B[?2004h')
  }, TEST_TIMEOUT_MS)

  it('composes the base and TUI bundle rows in the shipped profile', async () => {
    const result = await runDsh(['--profile', 'tui', '--dump-default-config'])

    expect(result.code, result.stderr).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain("name: '@deepseek-ai/dsh-agent'")
    expect(result.stdout).toContain("name: '@deepseek-ai/dsh-tui/startup'")
    expect(result.stdout).toContain("name: '@deepseek-ai/dsh-tui'")
    expect(result.stdout).toContain('inject:')
    expect(result.stdout).toContain('tuiStartup: null')
    expect(result.stdout).toContain('loader: null')
    expect(result.stdout).toContain('intercept:')
    expect(result.stdout).toContain('await: true')
  }, TEST_TIMEOUT_MS)

  it('renders assembled model turns, recovers from running Ctrl-C, and exits on Ctrl-D', async () => {
    const output = await runTuiPtySmoke({
      label: 'dsh TUI model turn and interrupt',
      binScript: dshBinScript,
      tsconfigPath,
      args: tuiArgs([], [scriptedAdapterPatch]),
      timeoutMs: PROCESS_TIMEOUT_MS,
      env: {
        DSH_HOME: join(sharedStateRoot, '.dsh'),
        DSH_AGENTS_HOME: join(sharedStateRoot, '.agents'),
      },
      actions: [
        { waitFor: 'scripted TUI ready.', send: 'Assemble this deterministic turn.\r' },
        { waitFor: 'Scripted assembled reply.', send: 'Keep streaming until interrupted.\r' },
        { waitFor: 'STREAMING_BEFORE_INTERRUPT', send: '\x03' },
        { waitFor: 'Turn cancelled.', send: 'Continue after interrupt.\r' },
        { waitFor: 'Continuation after interrupt completed.', send: '\x04' },
      ],
    })

    expect(output).toContain('DEEPSEEK')
    expect(output).toContain('Assemble this deterministic turn.')
    expect(output).toContain('Scripted assembled reply.')
    expect(output).toContain('STREAMING_BEFORE_INTERRUPT')
    expect(output).toContain('Turn cancelled.')
    expect(output).toContain('Continue after interrupt.')
    expect(output).toContain('Continuation after interrupt completed.')
    expect(output.indexOf('Turn cancelled.')).toBeGreaterThan(output.indexOf('STREAMING_BEFORE_INTERRUPT'))
    expect(output.indexOf('Continuation after interrupt completed.')).toBeGreaterThan(output.indexOf('Turn cancelled.'))
    expectTerminalRestored(output)
  }, TEST_TIMEOUT_MS)

  it('switches to a persisted session in process and continues it on the same PTY', async () => {
    const output = await runTuiPtySmoke({
      label: 'dsh TUI in-process resume',
      binScript: dshBinScript,
      tsconfigPath,
      args: tuiArgs([], [scriptedAdapterPatch]),
      timeoutMs: PROCESS_TIMEOUT_MS,
      env: {
        DSH_HOME: join(sharedStateRoot, '.dsh'),
        DSH_AGENTS_HOME: join(sharedStateRoot, '.agents'),
      },
      prepare: seedResumeSession,
      actions: [
        { waitFor: 'scripted TUI ready.', send: '/resume\r' },
        { waitFor: 'Resume target transcript', send: 'resume-target' },
        { waitFor: 'Resume session (1 of 1)', send: '\r' },
        { waitFor: 'Persisted resume answer.', send: 'Continue the resumed session.\r' },
        { waitFor: 'Resumed session continued.', send: '/exit\r' },
      ],
    })

    expect(output).toContain('Resume target transcript')
    expect(output).toContain('resume-target')
    expect(output).toContain('Persisted resume prompt.')
    expect(output).toContain('Persisted resume answer.')
    expect(output).toContain('Continue the resumed session.')
    expect(output).toContain('Resumed session continued.')
    expect(output.indexOf('Persisted resume answer.')).toBeGreaterThan(output.indexOf('Resume target transcript'))
    expect(output.indexOf('Resumed session continued.')).toBeGreaterThan(output.indexOf('Persisted resume answer.'))
    expectTerminalRestored(output)
  }, TEST_TIMEOUT_MS)

  it('restores terminal modes when a sibling fails during startup', async () => {
    const output = await runTuiPtySmoke({
      label: 'dsh TUI startup rollback',
      binScript: dshBinScript,
      tsconfigPath,
      args: tuiArgs([], [startupFailurePatch]),
      expectedExitCode: 1,
      timeoutMs: PROCESS_TIMEOUT_MS,
      env: {
        DSH_HOME: join(sharedStateRoot, '.dsh'),
        DSH_AGENTS_HOME: join(sharedStateRoot, '.agents'),
      },
    })

    expect(output).toContain('TUI_STARTUP_FAILURE_AFTER_RAW')
    expect(output).toContain('dsh: fatal load failure:')
    expect(output).toContain('TUI_STARTUP_FAILURE_FIXTURE')
    expectTerminalRestored(output)
  }, TEST_TIMEOUT_MS)
})
