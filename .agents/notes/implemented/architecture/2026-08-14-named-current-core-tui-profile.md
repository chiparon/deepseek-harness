# Agent Note: Named current-core TUI profile

Status: implemented

English | [中文](2026-08-14-named-current-core-tui-profile.zh.md)

## Problem

DeepSeek Harness lost its terminal frontend when the previous package no longer had a shipped composition. Restoring that source verbatim would also restore obsolete ownership: a launcher-chosen fixed session, process replacement for resume, and adapters coupled to superseded agent, interaction, skill, and model APIs. Leaving the package absent, however, removes a useful local interactive surface even though current master now has explicit profile bundles and stable provider-neutral services that can own the missing deployment.

The terminal also needs a single concurrency and teardown contract. Cordis events, agent events, inbox notifications, timers, keyboard input, modal interactions, and asynchronous session scans can all complete concurrently. Letting those producers mutate pi-tui components directly makes event ordering, shutdown, and terminal restoration depend on callback timing.

## Decision

**The TUI returns as the named `@deepseek-ai/dsh-tui` profile bundle.** `packages/bundle/tui/cordis.patch.yml` composes after `@deepseek-ai/dsh-base`; the built-in `tui` profile template is exactly base plus this bundle. The patch mounts the TUI startup parser, prompt-field registry, session-reference and projection support, question tool, Code Mode runtime, storage, tmux context, and one TUI runtime row. `dsh --profile tui` creates a fresh session and `dsh --profile tui --resume <id>` restores one. Help and rejected arguments never activate the terminal row.

**Current master owns all model-facing and durable behavior.** The profile uses Loader's dependency interceptor to activate the TUI only after the assembled tree settles; the runtime then calls the current `AgentRegistry.create` or `AgentRegistry.resume`. It installs `ModelSelection` during the unpublished agent setup scope and owns the returned exact `AgentHandle`. The TUI consumes current session events, append-origin history, `Agent` inbox/status APIs, `ToolRegistry` scoped definitions and presentation views, `UserQuestionService`, `UserApprovalService`, `CommandService`, `SkillRegistry`, `SessionReferenceResolver`, `SessionQueryEngine`, token-meter projections, and Cordis effect lifetimes. It defines no alternate agent loop, session format, tool wire protocol, permission policy, or model request protocol.

**Session switching is in-process and handle-exact.** `/resume` prepares the replacement root first, rechecks at commit that the same old handle is still current and idle, then disposes the old chat and its exact handle and mounts the new chat against the same process terminal. A failed preparation or commit precondition disposes the replacement and preserves the old channel. It neither changes process cwd nor invokes `execve`; workspace behavior comes from the restored session and current tool/session contracts. Terminal-card presenter paths resolve relative cwd values against that session workspace at the UI bridge.

## UI execution and lifecycle

One hard-bounded `UiMessageQueue` is the asynchronous base-UI boundary. Session, agent, inbox, keyboard, timer, and asynchronous session-reference completions publish typed messages to one reducer that owns transcript, editor, status, and render mutation. Consecutive session notifications occupy one tail range and the reducer catches up by sequence from the append-only session log; any intervening semantic message seals that range, preserving FIFO order. Required semantic overflow fails the TUI closed instead of allocating unbounded producer waiters, while render and status ticks use explicit keyed coalescing and may be dropped. Modal overlays, model/resume selectors, questions, and approvals retain effect-scoped controller ownership and settle back through their service contracts rather than pretending that every widget belongs to the base reducer. Code Mode sub-dispatch start/result events use the same current tool presenter path and correlate by `subCallId`.

The chat reconstructs only append-origin human transcript state and represents compaction at its durable log position. Text and reasoning render as Markdown, images render as metadata-only placeholders, and unknown or failing tool presenters degrade to terminal-safe generic output. All untrusted display sources pass through control-character escaping before reaching ANSI-aware components or the terminal title.

The TUI owns terminal acquisition and restoration. Shutdown first detaches input and event producers, closes and drains admitted UI work, cancels or settles overlays, questions, and approvals, disposes the owned handle before terminal restoration, drains terminal input, then stops pi-tui. Every teardown stage records failure without skipping later stages, so terminal restoration and process-exit reporting still run after an earlier listener, effect, handle, overlay, drain, or stop error. Approvals claim only the exact live root owned by the mounted TUI and offer allow-once or reject; policy remains in `dsh-user-approval`. Cordis effect disposal owns extension overlays and prevents queued work from outliving its provider.

## Historical reference boundary

The deleted official TUI around the parent of `10bb9cb` is the behavior and integration inventory: transcript rendering, commands, model and resume dialogs, questions, autocomplete, tool cards, timing, status, palette, terminal snapshots, and defensive terminal handling are ported feature by feature where current services still express them. Its launcher, fixed-session ownership, old agent/session adapters, and process-reexec resume path are not restored.

The Rust `soongenwong/claudecode` project is used only as an engineering reference for event-loop ownership, reducer/component separation, terminal guards, keyboard routing, async-to-UI channels, Markdown/diff rendering, and render performance. No source, assets, agent loop, session encoding, tool protocol, or permission model are copied from it.

This decision satisfies the explicit reintroduction conditions recorded by the archived [TUI package removal](../../archived/simplification/2026-08-04-remove-tui-package.md): the frontend now has a named shipped profile, a package boundary, concrete interaction providers, and assembled lifecycle/transcript acceptance. The removal record is archived as history rather than rewritten into its opposite.

## Verification

Package coverage includes startup parsing, profile composition, append-origin replay and live events, model and session selection, questions and exact-root approvals, the bounded UI queue, presenter and Code Mode cards, terminal-safe content, overlays, prompt rendering, component caching, and terminal snapshots. Assembled CLI coverage verifies help without terminal acquisition, non-TTY rejection, profile resolution, real PTY startup/exit/interruption/failure restoration, and composed config shape. TypeScript build, workspace constraints, Cordis config source-plane checks, Knip, lint, documentation synchronization, translation pairing, archive seals, and diff hygiene gate the package and bundle integration.

## Alternatives considered

**Restore the deleted package and launcher verbatim.** Rejected because it makes historical agent/session/interaction APIs authoritative again, duplicates current lifecycle ownership, and revives process replacement solely for one UI.

**Implement the Rust reference's application model.** Rejected because its UI engineering ideas are separable from its domain model. Importing its agent loop, session or tool representation, or permission behavior would fork current Harness contracts and create migration work in both directions.

**Keep the TUI as an unshipped reusable UI package.** Rejected for the same reason the previous package was removed: without a named composition, package tests cannot prove Loader ordering, exact root ownership, startup diagnostics, or real terminal cleanup.

**Let every callback mutate and render directly.** Rejected because callback completion order then becomes UI state order, redundant events cause avoidable rendering, and teardown cannot establish a point after which no producer touches the restored terminal.

**Put approval policy into the TUI.** Rejected because the UI is only an answerer for a current interaction service. Policy belongs to the approval service and remains reusable across other surfaces.

## Consequences

DeepSeek Harness again ships a local interactive terminal surface, now as an explicit profile over current core services. The package carries a substantial frontend and a patched pi-tui dependency, so its event/lifecycle tests and real PTY acceptance remain part of the cost. In return, current core contracts have a second assembled interactive consumer, terminal teardown has one owner, resume no longer replaces the process, and future UI work can change presentation without inventing parallel agent, persistence, tool, or permission semantics.
