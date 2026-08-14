# `@deepseek-ai/dsh-tui`

English | [中文](README.zh.md)

The interactive terminal profile for DeepSeek Harness. It uses [`@earendil-works/pi-tui`](https://www.npmjs.com/package/@earendil-works/pi-tui) for terminal rendering while keeping the current Harness `Session`, `Agent`, `AgentLoop`, tool, interaction, terminal, and Cordis lifecycles authoritative.

```sh
dsh --profile tui
dsh --profile tui --resume <session-id>
```

Both stdin and stdout must be TTYs. `--help`, invalid arguments, and config inspection finish before the runtime row acquires the terminal.

## Architecture

The bundle composes `@deepseek-ai/dsh-base` with a named TUI patch. Its startup plugin parses application arguments and publishes an immutable startup value. The runtime plugin uses the Loader dependency interceptor to keep its body and terminal acquisition pending until the assembled tree settles. It then creates or resumes a root through the current `AgentRegistry`, installs the current model-selection service in the agent setup scope, and owns the returned `AgentHandle` for exactly as long as the terminal channel is mounted.

`/resume` performs an in-process root switch. The replacement is prepared before the old chat and its exact handle are disposed, and the same process terminal is reused. The TUI does not create a second agent loop, session format, tool protocol, permission policy, or process-reexec launcher.

The base transcript reducer consumes append-origin session events as consecutive durable ranges through one bounded UI-local queue; any intervening live message seals the current range, and a sequence gap fails the mount. The same reducer owns base component state and rendering, while built-in and plugin UI extensions use effect-owned overlays whose live state is outside durable replay. Semantic messages retain FIFO order, while redundant render and status ticks coalesce. Closing the terminal stops producers, closes and drains the queue, settles questions and approvals, disposes the owned handle, drains terminal input, and then restores terminal state.

## Behavior

- Markdown assistant text, optional reasoning, durable image placeholders, and append-origin compaction markers.
- Tool cards driven by each current tool's `presentCall` / `presentResult` contract, including terminal output, bounded diffs, read/search/web fallback, and Code Mode sub-dispatch cards. Relative terminal-card directories resolve against the session workspace.
- `/model` over the current model catalog. Selection precedence is explicit TUI choice, latest logged request header, then the current default-model service.
- `/resume`, `/status`, `/details`, `/clear`, `/palette`, `/reload`, `/help`, and `/exit`, plus dynamically registered commands and user-invocable skills.
- `@` completion for workspace paths and, when composed, structured session references. Paths are suggestions only; the model still uses the normal read tool when contents are needed.
- FIFO Cordis-owned overlays for `userQuestions`, model selection, and other TUI extensions. Approval prompts claim only the exact live root owned by this TUI and expose `Allow once` or `Reject`; permission policy remains outside the UI.
- A standing todo panel, token/context/model prompt fields, per-step timing, retry notices, title projection, and terminal-safe escaping of untrusted text.

Useful keys:

| Key | Action |
|---|---|
| `Enter` | Submit while idle; steer while the agent is running |
| `Esc` / `Ctrl+C` | Cancel a running turn or the active dialog |
| `Ctrl+O` | Cycle tool cards through collapsed, expanded, and hidden |
| `Ctrl+R` | Toggle reasoning |
| `Ctrl+L` | Redraw |
| `Ctrl+D` | Exit while idle |

## Configuration

The profile patch supplies ordinary Loader configuration. Presentation defaults are also applied for direct embedders.

| Key | Default | Meaning |
|---|---:|---|
| `welcome` | unset | Optional startup-banner subtitle |
| `showReasoning` | `true` | Render reasoning blocks |
| `maxToolOutputLines` | `6` | Collapsed tool-card preview size |
| `maxDiffEditLength` | `1000` | Exact line-diff edit budget |
| `maxQuestionOptions` | `8` | Visible question options |
| `maxModelOptions` | `8` | Visible model rows |
| `maxResumeOptions` | `8` | Visible resume rows |
| `resumeScanConcurrency` | `4` | Concurrent cold resume-projection reads |
| `uiMessageQueueCapacity` | `512` | Hard UI-message admission capacity; semantic overflow fails closed |
| `questionDialogWidth` | `200` | Question width, clamped to the viewport |
| `questionDialogMaxHeight` | `20` | Question height bound |
| `modelDialogWidth` | `76` | Model-selector width |
| `modelDialogMaxHeight` | `20` | Model-selector height bound |
| `detailsDialogWidth` | `72` | Details-selector width |
| `fileSearchMaxResults` | `20` | Candidates shown for one path query |
| `fileSearchMaxEntries` | `10000` | Entries retained in the workspace index |
| `fileSearchExcludedDirectories` | `['.git', 'node_modules']` | Directory basenames excluded from indexing |
| `showHardwareCursor` | `false` | Show the terminal cursor at the IME marker |
| `title` | `DeepSeek Harness` | Terminal-window title suffix |

Theme options live under `theme`: `color`, `truecolor`, `leftPrompt`, `rightPrompt`, `inputPrompt`, and `inputPlaceholder`. Prompt templates interpolate registered TUI prompt fields such as `${cwd}`, `${model}`, `${context}`, and `${queued}`.

```yaml
- id: tui
  config:
    welcome: Coding agent ready.
    showReasoning: true
    uiMessageQueueCapacity: 512
    theme:
      truecolor: true
```

## Extension boundary

While mounted, `ctx.tui.openOverlay()` exposes an effect-owned overlay session, viewport metadata, semantic theme helpers, safe display escaping, redraw, close, and a lifetime signal. It deliberately does not expose the pi-tui tree, terminal, focus controller, or agent protocols. Overlay state is live UI state; it is never written to the session log or replayed.

## Model Experience

### File-reference system prompt

#### What the model sees

While the current agent can call `read`, the TUI contributes one system-prompt section at order 99 with the text below. File completion and highlighted `@path` text are otherwise presentation only.

##### Verbatim guidance

```markdown
Paths prefixed with @ are files explicitly referenced by the user. Use the read tool when their contents are needed; do not claim to have inspected a file before reading it.
```

#### Token effect

One fixed sentence is present on each request while `read` is visible. A submitted path has only the ordinary data-dependent cost of the user message that contains it; completion candidates add no tokens.

#### KV Cache effect

The section is prefix-stable while its text and the agent's `read` visibility are unchanged. A scope change that adds or removes `read` may invalidate reuse from this section.

### Manual skill invocation

#### What the model sees

For a user-invocable `/skill:<name> [instructions]`, the slash input itself is replaced by one ordinary user message containing the loaded skill body, an optional provider-owned resource-base line, and trailing instructions. The resource line and final instructions are omitted when absent. Unknown, unavailable, or non-user-invocable skills produce only a local notice. An accepted invocation has this form:

##### Skill message

```markdown
<skill name="<name>">
<resource-base-line>

<skill-content>
</skill>

<instructions>
```

#### Token effect

The full loaded skill body, optional resource line, and instructions are data-dependent and remain in history until compaction shadows them. Failed lookups add no model tokens.

#### KV Cache effect

An accepted invocation is an append-only user-message suffix and preserves the preceding reusable prefix. Different skill contents or instructions change only that suffix.

### Session-reference submissions

#### What the model sees

When the optional session-reference resolver is composed, submitting recognized `@session` references admits the human message followed atomically by the resolver-produced referenced-session context. The snapshot format and bounds belong to [`dsh-session-reference`](../../context/session-reference/README.md). Completion candidates and reference-loading errors stay local to the TUI.

#### Token effect

The submitted text and bounded referenced-session snapshot are data-dependent and remain in target history until compaction shadows them. A submission without references has only its ordinary user-message cost.

#### KV Cache effect

The admitted human and context messages extend the existing history, so earlier cacheable content remains reusable. A different reference capture changes the new suffix only.

## Known Limitations and Deferred Work

- **A real terminal is required** — both stdin and stdout must be TTYs; piped and automation-only use cases belong to the headless or ACP entry points.
- **Images use text placeholders** — image blocks render durable terminal-safe metadata instead of terminal graphics.
