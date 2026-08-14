/**
 * The terminal app's command-line provider: it parses `--resume` and `--help`,
 * then publishes {@link TUI_STARTUP_SERVICE}. The TUI runtime is an ordinary
 * consumer whose lazy config waits for that service.
 * @module @deepseek-ai/dsh-tui/startup
 */

import { Command } from 'commander'
import type { Context } from '@deepseek-ai/cordis'
import { parseCmdline } from '@deepseek-ai/dsh-cmdline'
import { SessionId } from '@deepseek-ai/dsh-session'

/** Stable Cordis plugin name. */
export const name = 'tui-startup'

/** Services required before the terminal invocation can be resolved. */
export const inject = ['cmdlineArgs']

/** Service provided by this plugin and injected by the TUI runtime. */
export const TUI_STARTUP_SERVICE = 'tuiStartup'

/** Invocation values consumed by the TUI runtime row. */
export interface TuiStartupValues {
  /** Persisted session selected by `--resume`, or absent for a fresh session. */
  resume?: SessionId
}

/** The terminal app flags as Commander parsed them. */
interface TuiOptions {
  resume?: string
}

/**
 * Build the terminal app command.
 * @returns a fresh program, so one process can parse more than once in tests.
 */
function tuiCommand(): Command {
  return new Command()
    .name('dsh --profile tui')
    .description('Run the interactive DeepSeek Harness terminal UI.')
    .helpOption('-h, --help', 'show this help')
    .option('--resume <session>', 'continue a persisted session by id')
    .addHelpText('after', `
Examples:
  dsh --profile tui                         start a new session
  dsh --profile tui --resume <session>      continue a persisted session
`)
}

/**
 * Parse and publish this terminal invocation as an ordinary Cordis service.
 * Help and rejected input publish nothing, so the injected runtime row never
 * acquires the terminal for an invocation that only prints diagnostics.
 * @param ctx - plugin context carrying the command line.
 */
export function apply(ctx: Context): void {
  const program = tuiCommand()
  program.action(() => {
    const options = program.opts<TuiOptions>()
    if (options.resume !== undefined && options.resume.trim() === '') {
      program.error('error: --resume needs a non-whitespace session id')
    }
    ctx.provide(TUI_STARTUP_SERVICE, {
      ...options.resume !== undefined && { resume: SessionId(options.resume) },
    } satisfies TuiStartupValues)
  })
  parseCmdline(ctx, program)
}
