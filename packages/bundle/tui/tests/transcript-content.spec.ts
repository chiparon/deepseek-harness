import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { FileDiff, ToolDefinition } from '@deepseek-ai/dsh-tools'
import { StepTimingTracker } from '../src/chat/timing.ts'
import { parseArguments } from '../src/components/content.ts'
import { StreamingAssistantComponent, ToolCardComponent } from '../src/components/transcript.ts'
import { createPalette, markdownTheme } from '../src/components/theme.ts'

const palette = createPalette(false)
const mdTheme = markdownTheme(palette)
const nullOutput: ToolDefinition['output'] = { schema: { type: 'null' }, render: () => [] }

function image(name = 'diagram.png'): ContentBlock {
  return {
    type: 'image',
    attachment: {
      attachmentId: 'attachment-1' as never,
      mediaType: 'image/png',
      bytes: 123,
      width: 640,
      height: 480,
      name,
    },
  }
}

function assistant(): StreamingAssistantComponent {
  return new StreamingAssistantComponent(
    { turn: 1, step: 1 },
    () => [],
    new StepTimingTracker(),
    () => 0,
    true,
    palette,
    mdTheme,
  )
}

function terminalCard(cwd: string | undefined, sessionCwd: string): ToolCardComponent {
  const definition = {
    name: 'bash',
    description: 'shell',
    parameters: {},
    output: nullOutput,
    execute: () => Promise.resolve(null),
    presentCall: () => ({ card: 'terminal' as const, title: 'pwd', ...cwd === undefined ? {} : { cwd } }),
  } satisfies ToolDefinition
  return new ToolCardComponent(
    'bash',
    parseArguments('{}'),
    definition,
    10,
    2_000,
    palette,
    mdTheme,
    sessionCwd,
  )
}

function diffCard(
  diffs: FileDiff[],
  options: { maxOutputLines?: number; maxDiffEditLength?: number } = {},
): ToolCardComponent {
  const definition = {
    name: 'edit',
    description: 'edit files',
    parameters: {},
    output: nullOutput,
    execute: () => Promise.resolve(null),
    presentCall: () => ({ card: 'diff' as const, title: 'Edit files', diffs }),
  } satisfies ToolDefinition
  return new ToolCardComponent(
    'edit',
    parseArguments('{}'),
    definition,
    options.maxOutputLines ?? 20,
    options.maxDiffEditLength ?? 100,
    palette,
    mdTheme,
  )
}

describe('transcript content boundaries', () => {
  it('rebuilds the assistant body once for an ordered chunk batch', () => {
    const component = assistant()
    const rebuild = vi.spyOn(component as unknown as { rebuild(): void }, 'rebuild')

    component.updateMany([
      { type: 'block-start', index: 0, blockType: 'text' },
      ...Array.from({ length: 200 }, () => ({ type: 'text-delta' as const, index: 0, text: 'x' })),
      { type: 'block-end', index: 0, block: { type: 'text', text: `${'x'.repeat(200)} done` } },
    ])

    expect(rebuild).toHaveBeenCalledTimes(1)
    expect(component.render(240).join('\n')).toContain(`${'x'.repeat(200)} done`)
  })

  it('renders assistant images as metadata-only placeholders, including folded continuations', () => {
    const component = assistant()
    component.settle([image('unsafe\u001b]2;title\u0007.png')])
    component.setFoldedContinuation(true)

    expect(component.hasVisibleBody()).toBe(true)
    const output = component.render(100).join('\n')
    expect(output).toContain('[Image: unsafe\\x1b]2;title\\x07.png (640x480)]')
    expect(output).not.toContain('\u001b')
  })

  it('resolves relative terminal presenter cwd against the session workspace', () => {
    const output = terminalCard('packages/bundle/tui', resolve('workspace')).render(120).join('\n')
    expect(output).toContain(resolve('workspace', 'packages/bundle/tui'))
  })

  it('uses the session workspace when a terminal presenter omits cwd', () => {
    const sessionCwd = resolve('workspace')
    expect(terminalCard(undefined, sessionCwd).render(120).join('\n')).toContain(sessionCwd)
  })

  it('preserves exact rows and totals for an ordinary diff', () => {
    const output = diffCard([{
      path: 'small.ts',
      oldText: 'same\nold\n',
      newText: 'same\nnew\n',
    }]).render(100).join('\n')

    expect(output).toContain('  same')
    expect(output).toContain('- old')
    expect(output).toContain('+ new')
    expect(output).toContain('└ +1 -1 · 1 file')
    expect(output).not.toContain('approximate')
    expect(output).not.toContain('diff output truncated')
  })

  it('bounds newline-free diff comparison, rendering, and terminal wrapping', () => {
    const card = diffCard([{
      path: 'huge.ts',
      oldText: `${'a'.repeat(50_000)}OLD_TAIL`,
      newText: `${'b'.repeat(50_000)}NEW_TAIL`,
    }], { maxOutputLines: 2, maxDiffEditLength: 1 })
    card.setVisibility('expanded')

    const output = card.render(80).join('\n')
    expect(output).toContain('[exact line diff omitted: input exceeds bounded render work]')
    expect(output).toContain('[diff output truncated: 6-line / 6144-character work bound]')
    expect(output).toContain('└ +≥1 -≥1 · 1 file · approximate')
    expect(output).not.toContain('OLD_TAIL')
    expect(output).not.toContain('NEW_TAIL')
    expect(output.length).toBeLessThan(10_000)
  })

  it('snapshots each admitted diff once and caches the bounded body across widths', () => {
    const reads = { path: 0, oldText: 0, newText: 0, laterDiff: 0 }
    const first = {
      get path() {
        reads.path += 1
        return 'bounded.ts'
      },
      get oldText() {
        reads.oldText += 1
        return Array.from({ length: 100 }, (_, index) => `old ${index}`).join('\n')
      },
      get newText() {
        reads.newText += 1
        return Array.from({ length: 100 }, (_, index) => `new ${index}`).join('\n')
      },
    }
    const diffs = [first] as FileDiff[]
    Object.defineProperty(diffs, 1, {
      configurable: true,
      get() {
        reads.laterDiff += 1
        throw new Error('the bounded renderer read a later diff')
      },
    })
    diffs.length = 2
    const card = diffCard(diffs, { maxOutputLines: 2, maxDiffEditLength: 1 })

    const firstOutput = card.render(80).join('\n')
    expect(firstOutput).toContain('· ≥1 files · approximate')
    expect(firstOutput).toContain('Ctrl+O to expand')
    expect(reads).toEqual({ path: 1, oldText: 1, newText: 1, laterDiff: 0 })
    card.render(70)
    expect(reads).toEqual({ path: 1, oldText: 1, newText: 1, laterDiff: 0 })
  })
})
