/**
 * TUI answerer for the current approval waterfall. It owns only requests for
 * the exact root Agent driven by this channel; policy and audit stay in
 * `@deepseek-ai/dsh-user-approval`.
 * @module @deepseek-ai/dsh-tui/chat/approvals
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ApprovalOutcome, ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import type { TuiOverlaySession } from '../extension/types.ts'
import { QuestionDialog } from '../components/dialogs.ts'
import type { ChatChannelDeps } from './channel.ts'

const ALLOW_ONCE = 'Allow once'
const REJECT = 'Reject'

interface PendingApproval {
  readonly request: ApprovalRequest
  readonly resolve: (outcome: ApprovalOutcome) => void
  overlay: TuiOverlaySession | undefined
  settled: boolean
}

/** Collaborators needed by the approval answerer. */
export interface ApprovalQueueDeps extends ChatChannelDeps {
  /** Exact root Agent this terminal owns. */
  readonly agent: Agent
  /** Current row budget after reserving the editor. */
  approvalMaxHeight(): number
}

/** Lifecycle for the channel's approval answerer. */
export interface ApprovalQueue {
  /** Cancel every owned request that has not settled. */
  cancelAll(): void
  /** Detach the waterfall listener. */
  unregister(): void
}

/**
 * Register a modal approval answerer for one exact TUI-owned root Agent.
 * @param deps - channel, Agent, and overlay collaborators.
 * @returns teardown controls used before Agent and terminal disposal.
 */
export function createApprovalQueue(deps: ApprovalQueueDeps): ApprovalQueue {
  const { ctx, agent, resolved, palette, overlayManager } = deps
  const pending = new Set<PendingApproval>()

  const settle = (item: PendingApproval, outcome: ApprovalOutcome): void => {
    if (item.settled) return
    item.settled = true
    pending.delete(item)
    void item.overlay?.close()
    item.overlay = undefined
    item.resolve(outcome)
  }

  const ask = (request: ApprovalRequest): Promise<ApprovalOutcome> =>
    new Promise<ApprovalOutcome>((resolve) => {
      const item: PendingApproval = {
        request,
        resolve,
        overlay: undefined,
        settled: false,
      }
      pending.add(item)
      if (request.signal?.aborted) {
        settle(item, 'cancelled')
        return
      }
      try {
        const session = overlayManager.open({
          ...request.signal === undefined ? {} : { signal: request.signal },
          create: () => new QuestionDialog(
            {
              id: `approval:${request.callId ?? request.toolName}`,
              header: 'Tool approval',
              question: `Allow ${request.toolName} to run once?`,
              ...request.reason === undefined ? {} : { detail: request.reason },
              options: [
                { label: ALLOW_ONCE, description: 'Permit only this exact tool call.' },
                { label: REJECT, description: 'Deny this tool call.' },
              ],
            },
            1,
            1,
            1,
            2,
            () => deps.approvalMaxHeight(),
            palette,
            (selection) => {
              settle(item, selection.selected.includes(ALLOW_ONCE) ? 'allowed-once' : 'rejected')
            },
            () => { settle(item, 'cancelled') },
            false,
          ),
          options: {
            width: resolved.questionDialogWidth,
            maxHeight: resolved.questionDialogMaxHeight,
          },
        }, 'inline')
        item.overlay = session
        void session.closed.then((outcome) => {
          if (item.settled) return
          settle(item, outcome.reason === 'error' ? 'unavailable' : 'cancelled')
        })
        deps.requestRender()
      } catch {
        settle(item, 'unavailable')
      }
    })

  const unregister = ctx.on('approval/request', (request, next) => {
    if (request.agent !== agent || !ctx.agents.roots().includes(agent) || deps.isDisposed()) return next()
    return ask(request)
  })

  return {
    cancelAll(): void {
      for (const item of [...pending]) settle(item, 'cancelled')
    },
    unregister,
  }
}
