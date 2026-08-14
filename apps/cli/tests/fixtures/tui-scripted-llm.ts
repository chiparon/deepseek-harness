import type { Context } from '@deepseek-ai/cordis'
import {
  LlmAdapter,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmResolvedModelInfo,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'

const PROVIDER = 'tui-scripted'
const MODEL = 'tui-scripted-model'
const ASSEMBLED_PROMPT = 'Assemble this deterministic turn.'
const INTERRUPT_PROMPT = 'Keep streaming until interrupted.'
const CONTINUE_PROMPT = 'Continue after interrupt.'
const RESUME_PROMPT = 'Continue the resumed session.'

function latestScriptedPrompt(options: GenerateOptions): string {
  const prompts = [ASSEMBLED_PROMPT, INTERRUPT_PROMPT, CONTINUE_PROMPT, RESUME_PROMPT]
  for (let index = options.messages.length - 1; index >= 0; index -= 1) {
    const message = options.messages[index]
    if (message?.role !== 'user') continue
    let text = ''
    for (const block of message.content) {
      if (block.type === 'text') text += block.text
    }
    const prompt = prompts.find(candidate => text.includes(candidate))
    if (prompt !== undefined) return prompt
  }
  return ''
}

async function* textChunks(text: string, signal: AbortSignal | undefined): AsyncIterable<StreamChunk> {
  signal?.throwIfAborted()
  yield { type: 'block-start', index: 0, blockType: 'text' }
  for (const character of text) {
    signal?.throwIfAborted()
    yield { type: 'text-delta', index: 0, text: character }
  }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'usage', usage: { inputTokens: 12, outputTokens: text.length } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

async function waitForAbort(signal: AbortSignal | undefined): Promise<never> {
  if (signal === undefined) throw new Error('scripted running turn received no cancellation signal')
  signal.throwIfAborted()
  return await new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => {
      reject(signal.reason instanceof Error
        ? signal.reason
        : new Error('scripted running turn aborted', { cause: signal.reason }))
    }, { once: true })
  })
}

/** Network-free model used only by the assembled CLI PTY acceptance suite. */
class ScriptedTuiAdapter extends LlmAdapter {
  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: MODEL, name: 'TUI acceptance model' }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider,
      id: model,
      name: 'TUI acceptance model',
      context: { contextWindow: 32_000 },
    })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (!options.system?.includes('CLI TUI acceptance model')) {
      throw new Error('scripted TUI request did not contain the assembled system prompt')
    }
    if ((options.tools?.length ?? 0) === 0) {
      throw new Error('scripted TUI request did not contain the assembled tool catalog')
    }
    const prompt = latestScriptedPrompt(options)
    if (prompt === INTERRUPT_PROMPT) {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'STREAMING_BEFORE_INTERRUPT' }
      await waitForAbort(options.signal)
    }
    const response = prompt === ASSEMBLED_PROMPT
      ? 'Scripted assembled reply.'
      : prompt === CONTINUE_PROMPT
        ? 'Continuation after interrupt completed.'
        : prompt === RESUME_PROMPT
          ? 'Resumed session continued.'
          : undefined
    if (response === undefined) {
      throw new Error(`scripted TUI received an unexpected prompt: ${JSON.stringify(prompt)}`)
    }
    yield* textChunks(response, options.signal)
  }
}

export const name = 'tui-scripted-llm'
export const inject = ['llm']

/** Register the deterministic adapter for the fixture process lifetime. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.llm.registerAdapter([PROVIDER], new ScriptedTuiAdapter()), 'TUI scripted adapter')
}
