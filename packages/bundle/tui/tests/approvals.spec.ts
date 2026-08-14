import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Component } from '@earendil-works/pi-tui'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ApprovalOutcome, ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import { createApprovalQueue, type ApprovalQueue } from '../src/chat/approvals.ts'
import { resolveTuiConfig } from '../src/config.ts'
import { createPalette } from '../src/components/theme.ts'
import { TuiOverlayManager, type TuiOverlayDriver } from '../src/extension/overlay-manager.ts'
import type { TuiTheme } from '../src/extension/types.ts'

class TestOverlayDriver implements TuiOverlayDriver {
  readonly shown: Component[] = []
  readonly hide = vi.fn()
  readonly invalidate = vi.fn()
  readonly reportError = vi.fn()

  constructor(private readonly showError?: Error) {}

  viewport(): { columns: number; rows: number } {
    return { columns: 120, rows: 40 }
  }

  theme(): TuiTheme {
    return createPalette(false)
  }

  display(value: string): string {
    return value
  }

  show(component: Component): { hide(): void } {
    this.shown.push(component)
    if (this.showError !== undefined) throw this.showError
    return { hide: this.hide }
  }
}

interface ApprovalTestRig {
  readonly ctx: Context
  readonly owned: Agent
  readonly other: Agent
  readonly driver: TestOverlayDriver
  readonly overlays: TuiOverlayManager
  readonly approvals: ApprovalQueue
  setDisposed(value: boolean): void
  detachOwned(): void
  cleanup(): Promise<void>
}

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function fakeAgent(ctx: Context, name: string): Agent {
  const id = SessionId(name)
  return { id, session: { id }, ctx } as unknown as Agent
}

async function createRig(showError?: Error): Promise<ApprovalTestRig> {
  const ctx = new Context()
  await ctx.plugin(AgentRegistry)
  const owned = fakeAgent(ctx, 'owned-root')
  const other = fakeAgent(ctx, 'other-root')
  const detachOwned = ctx.agents.enter(owned, undefined)
  const detachOther = ctx.agents.enter(other, undefined)
  const driver = new TestOverlayDriver(showError)
  const overlays = new TuiOverlayManager(driver)
  let disposed = false
  const approvals = createApprovalQueue({
    ctx,
    agent: owned,
    resolved: resolveTuiConfig(undefined),
    palette: createPalette(false),
    overlayManager: overlays,
    requestRender: vi.fn(),
    isDisposed: () => disposed,
    approvalMaxHeight: () => 20,
  })
  let cleaned = false
  const cleanup = async (): Promise<void> => {
    if (cleaned) return
    cleaned = true
    approvals.cancelAll()
    approvals.unregister()
    await overlays.dispose()
    detachOther()
    detachOwned()
  }
  cleanups.push(cleanup)
  return {
    ctx,
    owned,
    other,
    driver,
    overlays,
    approvals,
    setDisposed(value: boolean): void { disposed = value },
    detachOwned,
    cleanup,
  }
}

function ask(
  rig: ApprovalTestRig,
  agent: Agent = rig.owned,
  overrides: Partial<ApprovalRequest> = {},
  fallback: () => Promise<ApprovalOutcome> = () => Promise.resolve('unavailable'),
): Promise<ApprovalOutcome> {
  return rig.ctx.waterfall('approval/request', {
    agent,
    toolName: 'bash',
    ...overrides,
  }, fallback)
}

function drive(driver: TestOverlayDriver, ...inputs: string[]): void {
  const component = driver.shown.at(-1)
  if (component?.handleInput === undefined) throw new Error('expected an interactive approval overlay')
  for (const input of inputs) component.handleInput(input)
}

describe('createApprovalQueue', () => {
  it('claims only the exact live root owned by this TUI and delegates every other request', async () => {
    const rig = await createRig()
    const fallback = vi.fn(() => Promise.resolve<ApprovalOutcome>('unavailable'))

    const owned = ask(rig, rig.owned, {}, fallback)
    expect(rig.driver.shown).toHaveLength(1)
    expect(fallback).not.toHaveBeenCalled()
    drive(rig.driver, '\r')
    await expect(owned).resolves.toBe('allowed-once')

    await expect(ask(rig, rig.other, {}, fallback)).resolves.toBe('unavailable')
    expect(fallback).toHaveBeenCalledTimes(1)
    expect(rig.driver.shown).toHaveLength(1)

    rig.setDisposed(true)
    await expect(ask(rig, rig.owned, {}, fallback)).resolves.toBe('unavailable')
    expect(fallback).toHaveBeenCalledTimes(2)

    rig.setDisposed(false)
    rig.detachOwned()
    await expect(ask(rig, rig.owned, {}, fallback)).resolves.toBe('unavailable')
    expect(fallback).toHaveBeenCalledTimes(3)
  })

  it.each([
    { operation: 'allows the selected call once', inputs: ['\r'], outcome: 'allowed-once' as const },
    { operation: 'rejects the selected call', inputs: ['\x1b[B', '\r'], outcome: 'rejected' as const },
    { operation: 'cancels from escape', inputs: ['\x1b'], outcome: 'cancelled' as const },
  ])('$operation', async ({ inputs, outcome }) => {
    const rig = await createRig()
    const decision = ask(rig)

    drive(rig.driver, ...inputs)

    await expect(decision).resolves.toBe(outcome)
    expect(rig.driver.hide).toHaveBeenCalledTimes(1)
  })

  it('settles an aborted request as cancelled and ignores a late selection', async () => {
    const rig = await createRig()
    const controller = new AbortController()
    const settled = vi.fn()
    const decision = ask(rig, rig.owned, { signal: controller.signal })
    void decision.then(settled)

    controller.abort()

    await expect(decision).resolves.toBe('cancelled')
    drive(rig.driver, '\r')
    await Promise.resolve()
    expect(settled).toHaveBeenCalledOnce()
    expect(settled).toHaveBeenCalledWith('cancelled')
    expect(rig.driver.hide).toHaveBeenCalledOnce()
  })

  it('maps an overlay failure to unavailable and settles despite later teardown paths', async () => {
    const failure = new Error('show failed')
    const rig = await createRig(failure)
    const settled = vi.fn()
    const decision = ask(rig)
    void decision.then(settled)

    await expect(decision).resolves.toBe('unavailable')
    drive(rig.driver, '\r')
    rig.approvals.cancelAll()
    await rig.overlays.dispose()
    await Promise.resolve()

    expect(rig.driver.reportError).toHaveBeenCalledOnce()
    expect(rig.driver.reportError).toHaveBeenCalledWith(failure)
    expect(settled).toHaveBeenCalledOnce()
    expect(settled).toHaveBeenCalledWith('unavailable')
  })

  it('settles overlay disposal as cancelled exactly once', async () => {
    const rig = await createRig()
    const settled = vi.fn()
    const decision = ask(rig)
    void decision.then(settled)

    await rig.overlays.dispose()
    await expect(decision).resolves.toBe('cancelled')
    drive(rig.driver, '\r')
    rig.approvals.cancelAll()
    await Promise.resolve()

    expect(settled).toHaveBeenCalledOnce()
    expect(settled).toHaveBeenCalledWith('cancelled')
    expect(rig.driver.hide).toHaveBeenCalledOnce()
  })

  it('cancelAll settles active and queued approvals once', async () => {
    const rig = await createRig()
    const firstSettled = vi.fn()
    const secondSettled = vi.fn()
    const first = ask(rig, rig.owned, { toolName: 'bash' })
    const second = ask(rig, rig.owned, { toolName: 'pwsh' })
    void first.then(firstSettled)
    void second.then(secondSettled)

    rig.approvals.cancelAll()

    await expect(Promise.all([first, second])).resolves.toEqual(['cancelled', 'cancelled'])
    drive(rig.driver, '\r')
    await Promise.resolve()
    expect(firstSettled).toHaveBeenCalledOnce()
    expect(secondSettled).toHaveBeenCalledOnce()
    expect(rig.driver.hide).toHaveBeenCalledOnce()
  })

  it('unregister removes the answerer and delegates future owned requests', async () => {
    const rig = await createRig()
    const fallback = vi.fn(() => Promise.resolve<ApprovalOutcome>('rejected'))

    rig.approvals.unregister()

    await expect(ask(rig, rig.owned, {}, fallback)).resolves.toBe('rejected')
    expect(fallback).toHaveBeenCalledOnce()
    expect(rig.driver.shown).toHaveLength(0)
  })
})
