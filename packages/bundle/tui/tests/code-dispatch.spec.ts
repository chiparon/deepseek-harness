import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { CallId } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { createTuiTestHarness, disposeTuiTestHarness } from './harness.ts'
import { HeadlessTerminal } from './headless-terminal.ts'

const nestedTool = {
  name: 'nested_shell',
  description: 'Nested Code Mode shell call',
  parameters: {},
  output: { schema: { type: 'null' }, render: () => [] },
  execute: () => Promise.resolve(null),
  presentCall: () => ({
    card: 'terminal' as const,
    title: 'printf nested',
    cwd: 'packages/bundle/tui',
  }),
  presentResult: (_arguments, result) => ({
    card: 'terminal' as const,
    output: result.isError ? 'nested failed' : 'nested complete',
    exitCode: result.isError ? 1 : 0,
  }),
} satisfies ToolDefinition

const start = {
  rootCallId: CallId('root-code-call'),
  parentCallId: CallId('root-code-call'),
  subCallId: CallId('root-code-call:code:0'),
  name: nestedTool.name,
  arguments: { command: 'printf nested' },
}

function appendDispatch(session: Session): void {
  session.append('tool/code-dispatch-start', start)
  session.append('tool/code-dispatch', {
    ...start,
    isError: false,
    content: [{ type: 'text', text: 'nested complete' }],
  })
}

describe('Code Mode sub-dispatch transcript cards', () => {
  it('pairs live start/result events through the scoped native presenter', async () => {
    const terminal = new HeadlessTerminal(100, 32)
    const harness = await createTuiTestHarness(terminal, vi.fn(), {
      cwd: resolve('workspace'),
      tools: { [nestedTool.name]: nestedTool },
    })
    try {
      const before = terminal.frames
      harness.session.append('tool/code-dispatch-start', start)
      await terminal.waitForFrame(before)
      let snapshot = await terminal.snapshot({ includeScrollback: true })
      expect(snapshot).toContain('Tool / nested_shell')
      expect(snapshot).toContain(JSON.stringify(resolve('workspace', 'packages/bundle/tui')).slice(1, -1))

      const pendingFrame = terminal.frames
      harness.session.append('tool/code-dispatch', {
        ...start,
        isError: false,
        content: [{ type: 'text', text: 'nested complete' }],
      })
      await terminal.waitForFrame(pendingFrame)
      snapshot = await terminal.snapshot({ includeScrollback: true })
      expect(snapshot).toContain('nested complete')
      expect(snapshot).toContain('[exit 0]')
    } finally {
      await disposeTuiTestHarness(harness)
      await terminal.dispose()
    }
  })

  it('rebuilds a settled sub-dispatch card from append-origin history', async () => {
    const terminal = new HeadlessTerminal(100, 32)
    const harness = await createTuiTestHarness(terminal, vi.fn(), {
      tools: { [nestedTool.name]: nestedTool },
      beforeMount: appendDispatch,
    })
    try {
      await terminal.waitForFrame(0)
      const snapshot = await terminal.snapshot({ includeScrollback: true })
      expect(snapshot).toContain('Tool / nested_shell')
      expect(snapshot).toContain('nested complete')
      expect(snapshot).toContain('[exit 0]')
    } finally {
      await disposeTuiTestHarness(harness)
      await terminal.dispose()
    }
  })
})
