# Agent Note: pwsh UI presentation matches bash

Status: implemented

[English](2026-08-05-pwsh-ui-bash-parity.md) | 中文

## Problem

[pwsh 工具与 bash 对齐决策](../../implemented/feature/2026-08-02-pwsh-tool-bash-parity.md)让 `dsh-tool-pwsh` 在执行、marker 与后台任务上行为可互换，但面向人类的一半仍需要共享呈现：完成的 pwsh 前台调用会生成通用 `console` 围栏卡片，而 bash 工具会生成带解析退出状态 pill 的 terminal 卡。已交付的 Web 与[具名的当前核心 TUI profile](../architecture/2026-08-14-named-current-core-tui-profile.md)都会消费提供方结果视图，因此按前端添加 pwsh 知识会重新引入这种差异。

## Decision

`dsh-tool-pwsh` 的 `presentResult` 现在逐调用镜像 `dsh-tool-bash`：完成的前台结果是 `terminal` 卡，输出正文为去 marker 的渲染文本，退出状态 pill 为解析出的 `exitCode`/`signal`；后台 ack 与 `isError` 结果保持通用 `console` 围栏卡片；非单一文本块结果保持不变（`undefined`）。

解析是共享而非复制：`parseExitStatus`/`ParsedExitStatus` 从 `dsh-tool-bash` 的私有 render 模块迁入 `@deepseek-ai/dsh-shell` Service Definition 包（由其 index 导出），`dsh-tool-bash` 的 `render.ts` 再导出它，使源平面消费方保持单一导入根。两个工具的渲染器发出相同的 `[exit code: N]` / `[killed by signal: X]` marker，因此一个由 Service Definition 拥有的逆解析永远不会在孪生之间漂移——与 [shell-env 抽取](../../implemented/feature/2026-08-02-pwsh-tool-bash-parity.md) 处理 `DSH_*` 注册表时相同的「共享而非复制」形态。

Web UI 的卡片本身不需要任何按工具编写的代码：客户端的 terminal 卡桥接（`dsh-client-ui-conversation` 的 `terminal-card-model`）映射任意 `card: 'terminal'` 结果视图，因此 pwsh presenter 变更直接流经 bash 已有的同一渲染路径。TUI 同样通过通用 transcript 卡映射每一份 terminal 结果视图；其 profile 决策持有终端集成，而非工具专属呈现。折叠的 Web 工具行有一处客户端分类条目：`classifyTool('pwsh')` 现在归入 shell 家族行（`bash` variant，自有 `Pwsh` 标题），而非通用的 `others`「Tool call」行。一条 keyless 浏览器通道（`apps/web/tests/pwsh-terminal.e2e.ts`）预置一个会话，其 pwsh 调用/结果在回放时由真实工具呈现（api-proxy 从已记录的 args/result 内容重新计算视图），并钉住 terminal 卡 golden，包括退出 pill 与运行状态点。

## Alternatives considered

**从 `@deepseek-ai/dsh-tool-bash/src/render.ts` 导入 `parseExitStatus`。** 否决：workspace 导入在构建产物中保持外部引用，因此 `tool-pwsh` 会在每个消费方闭包中新增对 `tool-bash` 的硬运行时依赖（包括刻意只挂 pwsh 孪生、不挂 bash 的组合），且兄弟工具为一个函数而依赖其孪生会颠倒包间关系。seam 迁移把共享约定放在两个工具本就依赖的包上。

**新建专用呈现包（如 `@deepseek-ai/dsh-shell-present`）。** 否决：为一个纯函数新建包要付出 manifest（元数据清单）、module-graph/目录再生成与 README 内容的成本；`@deepseek-ai/dsh-shell` 已在两个工具的闭包中，且已拥有该解析重建的 `ShellRunResult` 事实。

**把解析复制进 `tool-pwsh` 的 render 模块（第三个孪生）。** 否决：复制的文本约定缺少共享实现就会漂移（[pwsh 工具与 bash 对齐](2026-08-02-pwsh-tool-bash-parity.md)）；解析与 marker 发出必须在同一处共同演化，而解析恰恰是 UI pill 依赖的约定。

## Consequences

- 使用 `dsh-tool-pwsh` 的 Windows 组合会向两个已交付 UI 暴露同一份 terminal 卡结果。Web 会渲染带 cwd 标题的卡片、原始输出、退出状态 pill、运行状态点，以及非零退出时的红色失败处理；TUI 使用其通用 terminal 卡 transcript 路径。
- `parseExitStatus` 成为 `@deepseek-ai/dsh-shell` 公开约定的一部分；`dsh-tool-bash/src/render.ts` 继续再导出它，bash 工具消费方零改动。
- 路线图的 UI 阶段通过 Web 与具名 TUI 共享的 terminal 卡视图保持完成；[Windows 默认组合](2026-08-01-windows-pwsh-default.md)也已交付。
- 验证：`dsh-shell` 在逐文件覆盖率门禁下拥有解析边界用例；`tool-pwsh` 的 presenter 套件镜像 `tool-bash` 的（干净/非零/信号/超时往返、形似 marker 的输出、后台/错误通用卡片、多块回退）；客户端行模型套件钉住 `Pwsh` shell 家族行；Web `pwsh-terminal` 通道与 TUI 通用 terminal 卡快照覆盖组装后的消费方。
