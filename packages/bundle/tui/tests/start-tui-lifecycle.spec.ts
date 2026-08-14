import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Terminal } from '@earendil-works/pi-tui'
import AgentRegistry, {
  type Agent,
  type AgentFactory,
  type AgentHandle,
  type CreateAgentOptions,
  type ResumeAgentOptions,
} from '@deepseek-ai/dsh-agent'
import AgentDefaultModelConfig from '@deepseek-ai/dsh-agent-default-model'
import CommandService from '@deepseek-ai/dsh-commands'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type { LlmCallConfig } from '@deepseek-ai/dsh-llm'
import SessionStore, {
  SESSION_FORMAT_VERSION,
  SessionId,
  type Session,
  type SessionEvent,
  type SessionHeader,
  type SessionId as SessionIdType,
} from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRegistry from '@deepseek-ai/dsh-tools'
import ApprovalService from '@deepseek-ai/dsh-user-approval'
import UserQuestionService from '@deepseek-ai/dsh-user-questions'
import TuiPromptService from '../src/prompt.ts'
import { startTui, type Config, type TuiRuntimeController } from '../src/index.ts'
import type { TuiRuntime } from '../src/runtime.ts'
import { TestSessionQueryService } from './session-query.ts'

class LifecycleTerminal implements Terminal {
  columns = 100
  rows = 36
  readonly kittyProtocolActive = false
  output = ''
  title = ''
  started = 0
  stopped = 0
  readonly drainInput = vi.fn(() => Promise.resolve())
  private onInput: (data: string) => void = () => {}
  private onResize: () => void = () => {}

  constructor(private readonly startError?: Error) {}

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.started += 1
    this.onInput = onInput
    this.onResize = onResize
    if (this.startError !== undefined) throw this.startError
  }

  stop(): void {
    this.stopped += 1
  }

  write(data: string): void {
    this.output += data
  }

  moveBy(lines: number): void {
    this.output += `[move:${String(lines)}]`
  }

  hideCursor(): void {}
  showCursor(): void {}
  clearLine(): void {}
  clearFromCursor(): void {}
  clearScreen(): void {}

  setTitle(title: string): void {
    this.title = title
  }

  setProgress(_active: boolean): void {}

  send(data: string): void {
    this.onInput(data)
  }

  resize(columns: number, rows = this.rows): void {
    this.columns = columns
    this.rows = rows
    this.onResize()
  }
}

interface PersistedSession {
  readonly header: SessionHeader
  readonly events: readonly SessionEvent[]
}

interface HandleRecord {
  readonly kind: 'create' | 'resume'
  readonly id: SessionIdType
  readonly handle: AgentHandle
  readonly dispose: ReturnType<typeof vi.fn<() => Promise<void>>>
}

interface LifecycleBench {
  readonly ctx: Context
  readonly terminal: LifecycleTerminal
  readonly exit: ReturnType<typeof vi.fn<(code: number) => void>>
  readonly records: HandleRecord[]
  readonly order: string[]
  start(config?: Config): TuiRuntimeController
  cleanup(): Promise<void>
}

interface BenchOptions {
  readonly persisted?: readonly PersistedSession[]
  readonly terminalStartError?: Error
  readonly createError?: Error
  readonly createDisposeError?: Error
  readonly resumeError?: Error
  readonly resumeGate?: Promise<void>
  readonly resumeCommitGate?: Promise<void>
}

const cleanupTasks: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanupTasks.splice(0).reverse()) await cleanup()
})

function requestHeaderEvent(seq: number, config: LlmCallConfig): SessionEvent {
  return {
    type: 'request/header',
    seq,
    time: 1_000 + seq,
    data: {
      header: { config },
      reason: seq === 0 ? 'initial' : 'change',
    },
  }
}

function persistedSession(
  id: string,
  configs: readonly LlmCallConfig[] = [],
  createdAt = Date.now() + 60_000,
): PersistedSession {
  const sessionId = SessionId(id)
  return {
    header: {
      version: SESSION_FORMAT_VERSION,
      id: sessionId,
      createdAt,
      cwd: process.cwd(),
    },
    events: configs.map((config, index) => requestHeaderEvent(index, config)),
  }
}

function terminalConfig(overrides: Config = {}): Config {
  return Object.assign({
    welcome: 'Lifecycle test',
    theme: { color: false, truecolor: false },
  }, overrides)
}

async function createBench(options: BenchOptions = {}): Promise<LifecycleBench> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt, { persona: '' })
  await ctx.plugin(CommandService)
  await ctx.plugin(ToolRegistry)
  await ctx.plugin(UserQuestionService)
  await ctx.plugin(ApprovalService)
  await ctx.plugin(TuiPromptService)
  await ctx.plugin(AgentDefaultModelConfig, {
    provider: 'default-provider',
    model: 'default-model',
  })

  const catalog: ModelSelection[] = [
    { provider: 'default-provider', model: 'default-model' },
    { provider: 'logged-provider', model: 'logged-old' },
    { provider: 'logged-provider', model: 'logged-latest' },
    { provider: 'explicit-provider', model: 'explicit-model' },
  ]
  ctx.provide('llm', {
    listProviders: () => [...new Set(catalog.map(item => item.provider))]
      .map(id => ({ id, name: id })),
    listModels: (provider: string) => Promise.resolve(catalog
      .filter(item => item.provider === provider)
      .map(item => ({ provider, id: item.model, name: item.model }))),
    resolveModelInfo: (provider: string, model: string) => Promise.resolve({
      provider,
      id: model,
      name: model,
      context: { contextWindow: 128_000 },
    }),
  } as never)
  ctx.provide('tokenMeter', { measure: () => ({ totalTokens: 0 }) } as never)

  const persisted = new Map((options.persisted ?? []).map(item => [item.header.id, item]))
  ctx.provide('sessionPersistence', {
    supportsRawArtifacts: false,
    locate: () => undefined,
    create: () => Promise.resolve(),
    append: () => Promise.resolve(),
    load: (id: SessionIdType) => {
      const item = persisted.get(id)
      return item === undefined
        ? Promise.reject(new Error(`missing persisted session ${id}`))
        : Promise.resolve({ meta: structuredClone(item.header), events: structuredClone(item.events) })
    },
    inspect: (id: SessionIdType) => {
      const item = persisted.get(id)
      return item === undefined
        ? Promise.reject(new Error(`missing persisted session ${id}`))
        : Promise.resolve({ meta: structuredClone(item.header), events: structuredClone(item.events) })
    },
    list: () => Promise.resolve([...persisted.values()].map(item => structuredClone(item.header))),
    listSnapshots: () => Promise.resolve([]),
  } as never)
  await ctx.plugin(TestSessionQueryService)

  const records: HandleRecord[] = []
  const order: string[] = []

  const publish = async (
    _ownerCtx: Context,
    kind: HandleRecord['kind'],
    id: SessionIdType,
    agentOptions: CreateAgentOptions['agentOptions'],
    setup: CreateAgentOptions['setup'],
    session: Session,
  ): Promise<AgentHandle> => {
    const agent = {} as Agent
    const agentCtx = ctx.extend({ agent })
    Object.assign(agent, {
      id,
      options: agentOptions ?? {},
      session,
      status: 'idle',
      ctx: agentCtx,
      cancel: () => {},
      followup: () => {},
      steer: () => {},
      inject: () => {},
      whenIdle: () => Promise.resolve(),
    } satisfies Partial<Agent>)
    const setupCommit = await setup?.(agentCtx)
    setupCommit?.commit()
    const detachSession = ctx.sessions.enter(session)
    const detachAgent = ctx.agents.enter(agent, undefined)
    ctx.sessions.announce(session)
    ctx.agents.announce(agent)
    order.push(`${kind}:ready:${id}`)
    let disposed = false
    const dispose = vi.fn(async (): Promise<void> => {
      if (disposed) return
      disposed = true
      order.push(`dispose:${id}`)
      detachAgent()
      detachSession()
      if (kind === 'create' && options.createDisposeError !== undefined) {
        throw options.createDisposeError
      }
    })
    const handle = { agent, dispose }
    records.push({ kind, id, handle, dispose })
    return handle
  }

  const factory: AgentFactory = {
    async createAgent(ownerCtx, createOptions) {
      order.push(`create:start:${createOptions.sessionId}`)
      if (options.createError !== undefined) throw options.createError
      createOptions.signal?.throwIfAborted()
      const session = ctx.sessions.prepare(createOptions.sessionId, {
        ...createOptions.meta === undefined ? {} : { meta: createOptions.meta },
      })
      return publish(
        ownerCtx,
        'create',
        createOptions.sessionId,
        createOptions.agentOptions,
        createOptions.setup,
        session,
      )
    },
    async resume(ownerCtx, resumeOptions: ResumeAgentOptions) {
      const id = resumeOptions.resumeSessionId
      order.push(`resume:start:${id}`)
      await options.resumeGate
      if (options.resumeError !== undefined) throw options.resumeError
      resumeOptions.signal?.throwIfAborted()
      const item = persisted.get(id)
      if (item === undefined) throw new Error(`missing persisted session ${id}`)
      const session = ctx.sessions.prepare(id, {
        seed: [...structuredClone(item.events)],
        meta: structuredClone(item.header),
        seedSource: 'persistence',
      })
      const handle = await publish(
        ownerCtx,
        'resume',
        id,
        resumeOptions.agentOptions,
        resumeOptions.setup,
        session,
      )
      await options.resumeCommitGate
      return handle
    },
  }
  ctx.agents.setFactory(factory)

  const terminal = new LifecycleTerminal(options.terminalStartError)
  const exit = vi.fn<(code: number) => void>()
  const controllers: TuiRuntimeController[] = []
  let cleaned = false
  const cleanup = async (): Promise<void> => {
    if (cleaned) return
    cleaned = true
    for (const controller of controllers.reverse()) await controller.dispose()
    await ctx.fiber.dispose()
  }
  cleanupTasks.push(cleanup)

  return {
    ctx,
    terminal,
    exit,
    records,
    order,
    start(config: Config = {}): TuiRuntimeController {
      const runtime: TuiRuntime = {
        terminal,
        exit,
        formatCwd: cwd => cwd ?? '',
        gitBranch: () => undefined,
      }
      const controller = startTui(ctx, terminalConfig(config), runtime)
      controllers.push(controller)
      return controller
    },
    cleanup,
  }
}

describe('startTui owned lifecycle', () => {
  it('creates a fresh root with the default model and disposes its exact handle once', async () => {
    const bench = await createBench()
    const controller = bench.start()

    await controller.ready

    expect(bench.records).toHaveLength(1)
    expect(bench.records[0]?.kind).toBe('create')
    expect(bench.records[0]?.id).toMatch(/^session-/u)
    expect(bench.ctx.tuiPrompt.get('model')).toContain('default-model')
    expect(bench.terminal.started).toBe(1)

    const owned = bench.records[0] as HandleRecord
    await controller.dispose()
    await controller.dispose()

    expect(owned.dispose).toHaveBeenCalledOnce()
    expect(bench.ctx.agents.get(owned.id)).toBeUndefined()
    expect(bench.ctx.sessions.get(owned.id)).toBeUndefined()
    expect(bench.terminal.stopped).toBe(1)
  })

  it('resumes the requested persisted session instead of creating one', async () => {
    const saved = persistedSession('saved-session')
    const bench = await createBench({ persisted: [saved] })
    const controller = bench.start({ resume: saved.header.id })

    await controller.ready

    expect(bench.records.map(record => [record.kind, record.id])).toEqual([
      ['resume', saved.header.id],
    ])
    expect(bench.ctx.agents.get(saved.header.id)).toBe(bench.records[0]?.handle.agent)

    await controller.dispose()
    expect(bench.records[0]?.dispose).toHaveBeenCalledOnce()
  })

  it('uses explicit selection over the latest logged header, and the latest header over the default', async () => {
    const saved = persistedSession('model-session', [
      { provider: 'logged-provider', model: 'logged-old' },
      { provider: 'logged-provider', model: 'logged-latest' },
    ])
    const bench = await createBench({ persisted: [saved] })
    const controller = bench.start({ resume: saved.header.id })
    await controller.ready

    expect(bench.ctx.tuiPrompt.get('model')).toContain('logged-latest')
    expect(bench.ctx.tuiPrompt.get('model')).not.toContain('default-model')
    const agent = bench.records[0]?.handle.agent
    if (agent === undefined) throw new Error('expected resumed Agent')
    await vi.waitFor(() => {
      expect(bench.ctx.commands.find(agent, 'model')).toBeDefined()
    })

    await expect(bench.ctx.commands.execute(
      agent,
      '/model explicit-provider/explicit-model',
      new AbortController().signal,
    )).resolves.toBeDefined()
    await vi.waitFor(() => {
      expect(bench.ctx.tuiPrompt.get('model')).toContain('explicit-model')
    })

    expect(bench.ctx.tuiPrompt.get('model')).not.toContain('logged-latest')
  })

  it('prepares an in-process replacement before disposing the old handle and reuses the terminal', async () => {
    const gate = Promise.withResolvers<undefined>()
    const target = persistedSession('switch-target')
    const bench = await createBench({ persisted: [target], resumeGate: gate.promise })
    const controller = bench.start()
    await controller.ready
    const old = bench.records[0] as HandleRecord
    await vi.waitFor(() => {
      expect(bench.ctx.commands.find(old.handle.agent, 'resume')).toBeDefined()
    })

    await expect(bench.ctx.commands.execute(
      old.handle.agent,
      '/resume',
      new AbortController().signal,
    )).resolves.toBeDefined()
    await vi.waitFor(() => {
      expect(bench.terminal.output).toContain(target.header.id)
    })
    bench.terminal.send('\r')
    await vi.waitFor(() => {
      expect(bench.order).toContain(`resume:start:${target.header.id}`)
    })

    expect(old.dispose).not.toHaveBeenCalled()
    expect(bench.terminal.stopped).toBe(0)
    expect(bench.ctx.agents.get(old.id)).toBe(old.handle.agent)

    gate.resolve(undefined)
    await vi.waitFor(() => {
      expect(bench.terminal.started).toBe(2)
    })

    const replacement = bench.records.find(record => record.id === target.header.id)
    expect(replacement?.kind).toBe('resume')
    expect(bench.order.indexOf(`resume:ready:${target.header.id}`))
      .toBeLessThan(bench.order.indexOf(`dispose:${old.id}`))
    expect(old.dispose).toHaveBeenCalledOnce()
    expect(bench.terminal.stopped).toBe(1)
    expect(bench.ctx.agents.roots()).toEqual([replacement?.handle.agent])

    await controller.dispose()
    expect(replacement?.dispose).toHaveBeenCalledOnce()
    expect(bench.terminal.started).toBe(2)
    expect(bench.terminal.stopped).toBe(2)
  })

  it('keeps the current channel mounted when replacement preparation fails', async () => {
    const target = persistedSession('broken-switch-target')
    const bench = await createBench({
      persisted: [target],
      resumeError: new Error('replacement preparation failed'),
    })
    const controller = bench.start()
    await controller.ready
    const current = bench.records[0] as HandleRecord
    await vi.waitFor(() => {
      expect(bench.ctx.commands.find(current.handle.agent, 'resume')).toBeDefined()
    })

    await expect(bench.ctx.commands.execute(
      current.handle.agent,
      '/resume',
      new AbortController().signal,
    )).resolves.toBeDefined()
    await vi.waitFor(() => {
      expect(bench.terminal.output).toContain(target.header.id)
    })
    bench.terminal.send('\r')

    await vi.waitFor(() => {
      expect(bench.terminal.output).toContain('Resume failed: replacement preparation failed')
    })
    expect(current.dispose).not.toHaveBeenCalled()
    expect(bench.ctx.agents.roots()).toEqual([current.handle.agent])
    expect(bench.terminal.started).toBe(1)
    expect(bench.terminal.stopped).toBe(0)
    expect(bench.exit).not.toHaveBeenCalled()

    await controller.dispose()
    expect(current.dispose).toHaveBeenCalledOnce()
  })

  it('abandons a prepared replacement when the current Agent starts running before commit', async () => {
    const gate = Promise.withResolvers<undefined>()
    const target = persistedSession('commit-race-target')
    const bench = await createBench({ persisted: [target], resumeCommitGate: gate.promise })
    const controller = bench.start()
    await controller.ready
    const current = bench.records[0] as HandleRecord
    await vi.waitFor(() => {
      expect(bench.ctx.commands.find(current.handle.agent, 'resume')).toBeDefined()
    })

    await expect(bench.ctx.commands.execute(
      current.handle.agent,
      '/resume',
      new AbortController().signal,
    )).resolves.toBeDefined()
    await vi.waitFor(() => {
      expect(bench.terminal.output).toContain(target.header.id)
    })
    bench.terminal.send('\r')
    await vi.waitFor(() => {
      expect(bench.records.some(record => record.id === target.header.id)).toBe(true)
    })

    const replacement = bench.records.find(record => record.id === target.header.id)
    Object.assign(current.handle.agent, { status: 'running' })
    gate.resolve(undefined)

    await vi.waitFor(() => {
      expect(bench.terminal.output).toContain(
        'Resume failed: The current Agent started running before the session switch could commit',
      )
    })
    expect(replacement?.dispose).toHaveBeenCalledOnce()
    expect(current.dispose).not.toHaveBeenCalled()
    expect(bench.ctx.agents.get(current.id)).toBe(current.handle.agent)
    expect(bench.terminal.started).toBe(1)
    expect(bench.terminal.stopped).toBe(0)
    expect(bench.exit).not.toHaveBeenCalled()

    Object.assign(current.handle.agent, { status: 'idle' })
    await controller.dispose()
    expect(current.dispose).toHaveBeenCalledOnce()
  })

  it('disposes a prepared replacement when the previous channel teardown rejects', async () => {
    const target = persistedSession('teardown-failure-target')
    const bench = await createBench({
      persisted: [target],
      createDisposeError: new Error('previous handle teardown failed'),
    })
    const controller = bench.start()
    await controller.ready
    const previous = bench.records[0] as HandleRecord
    await vi.waitFor(() => {
      expect(bench.ctx.commands.find(previous.handle.agent, 'resume')).toBeDefined()
    })

    await expect(bench.ctx.commands.execute(
      previous.handle.agent,
      '/resume',
      new AbortController().signal,
    )).resolves.toBeDefined()
    await vi.waitFor(() => {
      expect(bench.terminal.output).toContain(target.header.id)
    })
    bench.terminal.send('\r')

    await vi.waitFor(() => { expect(bench.exit).toHaveBeenCalledWith(1) })
    const replacement = bench.records.find(record => record.id === target.header.id)
    expect(replacement?.dispose).toHaveBeenCalledOnce()
    expect(previous.dispose).toHaveBeenCalledOnce()
    expect(bench.ctx.agents.roots()).toEqual([])
    expect(bench.terminal.stopped).toBe(1)
    expect(bench.terminal.output).toContain('previous handle teardown failed')

    await controller.dispose()
    expect(replacement?.dispose).toHaveBeenCalledOnce()
  })

  it('disposes the prepared handle when terminal startup fails', async () => {
    const failure = new Error('terminal start failed')
    const bench = await createBench({ terminalStartError: failure })
    const controller = bench.start()

    await controller.ready

    expect(bench.exit).toHaveBeenCalledOnce()
    expect(bench.exit).toHaveBeenCalledWith(1)
    expect(bench.terminal.output).toContain('terminal start failed')
    expect(bench.records).toHaveLength(1)
    expect(bench.records[0]?.dispose).toHaveBeenCalledOnce()
    expect(bench.ctx.agents.roots()).toEqual([])
    expect(bench.terminal.stopped).toBe(1)

    await controller.dispose()
    expect(bench.records[0]?.dispose).toHaveBeenCalledOnce()
  })

  it('reports a factory startup failure without acquiring the terminal', async () => {
    const failure = new Error('factory unavailable')
    const bench = await createBench({ createError: failure })
    const controller = bench.start()

    await controller.ready

    expect(bench.records).toHaveLength(0)
    expect(bench.terminal.started).toBe(0)
    expect(bench.exit).toHaveBeenCalledWith(1)
    expect(bench.terminal.output).toContain('factory unavailable')
  })
})
