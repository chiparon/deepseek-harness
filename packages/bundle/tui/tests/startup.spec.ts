/**
 * The TUI command-line provider over a real Loader tree: a successful parse
 * releases the runtime config, while help and usage errors leave it pending.
 */

import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { internals, provideCmdline } from '@deepseek-ai/dsh-cmdline'
import { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, describe, expect, it } from 'vitest'
import { apply, TUI_STARTUP_SERVICE, type TuiStartupValues } from '../src/startup.ts'

/** Effects observed during one fixture boot. */
interface Observed {
  exits: number[]
  out: string
  providerFailure: boolean
  providerSettled: boolean
  runtimeConfig?: unknown
  runtimeStartedAfterSettlement?: boolean
}

const disposers: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose()
  internals.stdout = process.stdout
  internals.stderr = process.stderr
})

/**
 * Mount the real startup provider and an injection-ordered runtime stand-in.
 * @param args - the invocation's inner arguments.
 * @returns the published value and observed runtime/process effects.
 */
async function bootStartup(args: string[], options: { providerFailure?: boolean } = {}): Promise<{
  values: TuiStartupValues | undefined
  observed: Observed
  bootError?: unknown
}> {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-tui-startup-'))
  const observed: Observed = {
    exits: [],
    out: '',
    providerFailure: options.providerFailure ?? false,
    providerSettled: false,
  }
  writeFileSync(join(dir, 'runtime.mjs'), `
export function apply(_ctx, config) {
  globalThis.__tuiStartupObserved.runtimeConfig = config
  globalThis.__tuiStartupObserved.runtimeStartedAfterSettlement = globalThis.__tuiStartupObserved.providerSettled
}
`)
  writeFileSync(join(dir, 'startup.mjs'), `
export const name = 'tui-startup'
export const inject = ['cmdlineArgs']
export const apply = async ctx => {
  globalThis.__tuiStartupApply(ctx)
  await new Promise(resolve => setTimeout(resolve, 10))
  if (globalThis.__tuiStartupObserved.providerFailure) {
    throw new Error('TUI_STARTUP_BARRIER_FAILURE')
  }
  globalThis.__tuiStartupObserved.providerSettled = true
  return () => {}
}
`)
  writeFileSync(join(dir, 'cordis.yml'), [
    '- id: tui',
    `  name: ${pathToFileURL(join(dir, 'runtime.mjs')).href}`,
    '  inject:',
    `    ${TUI_STARTUP_SERVICE}: null`,
    '    loader: null',
    '  intercept:',
    '    loader:',
    '      await: true',
    '  config:',
    '    resume: !!js ctx.tuiStartup.resume',
    '- id: tui-startup',
    `  name: ${pathToFileURL(join(dir, 'startup.mjs')).href}`,
    '',
  ].join('\n'))
  const observing = { write: (chunk: string) => { observed.out += chunk; return true } }
  internals.stdout = observing
  internals.stderr = observing
  const globals = globalThis as unknown as {
    __tuiStartupApply: typeof apply
    __tuiStartupObserved: Observed
  }
  globals.__tuiStartupApply = apply
  globals.__tuiStartupObserved = observed

  const ctx = new Context()
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  provideCmdline(ctx, { args, exit: code => void observed.exits.push(code) })
  disposers.push(async () => { await ctx.fiber.dispose() })
  let bootError: unknown
  try {
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(join(dir, 'cordis.yml')).href } })
    await ctx.loader.await()
  } catch (error: unknown) {
    if (!options.providerFailure) throw error
    bootError = error
  }
  return {
    values: ctx.get(TUI_STARTUP_SERVICE) as TuiStartupValues | undefined,
    observed,
    ...bootError === undefined ? {} : { bootError },
  }
}

describe('TUI command-line provider', () => {
  it('publishes a branded resume id into the runtime config', async () => {
    const { values, observed } = await bootStartup(['--resume', 'saved-session'])
    expect(values).toEqual({ resume: SessionId('saved-session') })
    expect(observed.runtimeConfig).toEqual(values)
    expect(observed.runtimeStartedAfterSettlement).toBe(true)
    expect(observed.exits).toEqual([])
  })

  it('releases the runtime with no resume id for a fresh session', async () => {
    const { values, observed } = await bootStartup([])
    expect(values).toEqual({})
    expect(observed.runtimeConfig).toEqual({ resume: undefined })
    expect(observed.runtimeStartedAfterSettlement).toBe(true)
    expect(observed.exits).toEqual([])
  })

  it('never acquires the runtime when a sibling fails before Loader settlement', async () => {
    const { observed, bootError } = await bootStartup([], { providerFailure: true })

    expect(bootError).toBeInstanceOf(Error)
    expect((bootError as Error).message).toContain('TUI_STARTUP_BARRIER_FAILURE')
    expect(observed.providerSettled).toBe(false)
    expect(observed.runtimeConfig).toBeUndefined()
    expect(observed.runtimeStartedAfterSettlement).toBeUndefined()
  })

  it('prints its own help and leaves the runtime pending', async () => {
    const { values, observed } = await bootStartup(['--help'])
    expect(observed.out).toContain('dsh --profile tui')
    expect(observed.out).toContain('--resume')
    expect(values).toBeUndefined()
    expect(observed.runtimeConfig).toBeUndefined()
    expect(observed.exits).toEqual([0])
  })

  it.each([
    { args: ['--resume='], message: '--resume needs a non-whitespace session id' },
    { args: ['--resume', '   '], message: '--resume needs a non-whitespace session id' },
    { args: ['--resume'], message: "option '--resume <session>' argument missing" },
    { args: ['--unknown'], message: "unknown option '--unknown'" },
  ])('rejects invalid input before the runtime activates ($args)', async ({ args, message }) => {
    const { values, observed } = await bootStartup(args)
    expect(observed.out).toContain(message)
    expect(values).toBeUndefined()
    expect(observed.runtimeConfig).toBeUndefined()
    expect(observed.exits).toEqual([1])
  })
})
