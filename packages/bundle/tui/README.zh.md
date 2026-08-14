# `@deepseek-ai/dsh-tui`

[English](README.md) | 中文

DeepSeek Harness 的交互式终端 profile。终端渲染基于 [`@earendil-works/pi-tui`](https://www.npmjs.com/package/@earendil-works/pi-tui)，同时严格以当前 Harness 的 `Session`、`Agent`、`AgentLoop`、工具、交互、终端与 Cordis 生命周期为架构真源。

```sh
dsh --profile tui
dsh --profile tui --resume <session-id>
```

stdin 与 stdout 必须同时是 TTY。`--help`、非法参数和配置检查会在运行时配置行获取终端之前结束。

## 架构

该组合包把 `@deepseek-ai/dsh-base` 与具名 TUI patch 组合起来。启动插件解析应用参数并发布不可变的启动值；运行时插件使用 Loader 依赖拦截器，在组装树稳定前保持自身主体和终端获取处于等待状态。随后它通过当前 `AgentRegistry` 创建或恢复 root，在 agent setup 作用域安装当前模型选择服务，并在终端挂载期间精确持有返回的 `AgentHandle`。

`/resume` 在进程内切换 root：先准备替代对象，再释放旧聊天界面及其精确 handle，并复用同一个进程终端。TUI 不会另建 agent loop、会话格式、工具协议、权限策略或进程 re-exec 启动器。

基础 transcript reducer 通过一个有界 UI 本地队列，把 append-origin 会话事件作为连续的 durable 区间消费；任何插入的实时消息都会封闭当前区间，序号缺口则会使本次挂载失败。同一个 reducer 持有基础组件状态与渲染，内置及插件 UI 扩展则使用 effect-owned overlay，其实时状态不参与持久化回放。语义消息保持 FIFO，重复的 render 与 status tick 会合并。关闭时先停止生产者，关闭并排空队列，结算问题和审批，再释放自有 handle、排空终端输入并恢复终端状态。

## 行为

- Markdown assistant 文本、可选 reasoning、持久图像占位信息，以及 append-origin compaction 标记。
- 工具卡片使用当前工具的 `presentCall` / `presentResult` 约定，支持终端输出、有界 diff、read/search/web 回退与 Code Mode 子调用。终端卡片的相对目录以会话 workspace 为基准解析。
- `/model` 使用当前模型目录。选择优先级为：TUI 显式选择、最近一次已记录请求头、当前默认模型服务。
- `/resume`、`/status`、`/details`、`/clear`、`/palette`、`/reload`、`/help`、`/exit`，以及动态注册的命令和用户可调用 skill。
- `@` 补全 workspace 路径；组合了相应服务时也补全结构化会话引用。路径只作为建议，真正需要内容时模型仍通过普通 read 工具读取。
- `userQuestions`、模型选择器与 TUI 扩展共用 Cordis 所有的 FIFO overlay。审批提示只认领本 TUI 精确持有且仍存活的 root，并提供 `Allow once` / `Reject`；权限策略仍在 UI 之外。
- 常驻 todo 面板、token/context/model 提示字段、逐 step 计时、重试通知、标题投影，以及对不可信文本的终端安全转义。

常用按键：

| 按键 | 行为 |
|---|---|
| `Enter` | 空闲时提交；运行时发送 steering |
| `Esc` / `Ctrl+C` | 取消运行中的 turn 或当前对话框 |
| `Ctrl+O` | 在折叠、展开、隐藏三种工具卡片状态间切换 |
| `Ctrl+R` | 切换 reasoning 显示 |
| `Ctrl+L` | 重绘 |
| `Ctrl+D` | 空闲时退出 |

## 配置

profile patch 提供普通 Loader 配置；直接嵌入时也会应用同一组展示默认值。

| 键 | 默认值 | 含义 |
|---|---:|---|
| `welcome` | 未设置 | 可选的启动 banner 副标题 |
| `showReasoning` | `true` | 渲染 reasoning 块 |
| `maxToolOutputLines` | `6` | 折叠工具卡片的预览行数 |
| `maxDiffEditLength` | `1000` | 精确行级 diff 的编辑预算 |
| `maxQuestionOptions` | `8` | 可见问题选项数 |
| `maxModelOptions` | `8` | 可见模型行数 |
| `maxResumeOptions` | `8` | 可见恢复会话行数 |
| `resumeScanConcurrency` | `4` | 冷恢复投影并发读取数 |
| `uiMessageQueueCapacity` | `512` | UI 消息硬性接纳容量；语义消息溢出时失败关闭 |
| `questionDialogWidth` | `200` | 问题面板宽度（受 viewport 限制） |
| `questionDialogMaxHeight` | `20` | 问题面板高度上限 |
| `modelDialogWidth` | `76` | 模型选择器宽度 |
| `modelDialogMaxHeight` | `20` | 模型选择器高度上限 |
| `detailsDialogWidth` | `72` | 细节选择器宽度 |
| `fileSearchMaxResults` | `20` | 单次路径查询显示的候选数 |
| `fileSearchMaxEntries` | `10000` | workspace 索引保留的条目数 |
| `fileSearchExcludedDirectories` | `['.git', 'node_modules']` | 索引排除的目录 basename |
| `showHardwareCursor` | `false` | 在 IME marker 处显示终端光标 |
| `title` | `DeepSeek Harness` | 终端窗口标题后缀 |

主题选项位于 `theme`：`color`、`truecolor`、`leftPrompt`、`rightPrompt`、`inputPrompt` 和 `inputPlaceholder`。提示模板可插值已注册的 TUI prompt 字段，例如 `${cwd}`、`${model}`、`${context}` 与 `${queued}`。

```yaml
- id: tui
  config:
    welcome: Coding agent ready.
    showReasoning: true
    uiMessageQueueCapacity: 512
    theme:
      truecolor: true
```

## 扩展边界

挂载期间，`ctx.tui.openOverlay()` 提供 effect-owned overlay session、viewport 元数据、语义主题 helper、安全显示转义、重绘、关闭和生命周期 signal。它不会暴露 pi-tui 组件树、终端、焦点控制器或 agent 协议。overlay 是实时 UI 状态，不写入会话日志，也不会回放。

## 模型体验

### 文件引用 system prompt

#### 模型看到的内容

当前 agent 能调用 `read` 时，TUI 会在顺序 99 注册一个包含下列文本的 system-prompt section。文件补全与高亮显示的 `@path` 文本除此以外只属于展示。

##### 原文指引

```markdown
Paths prefixed with @ are files explicitly referenced by the user. Use the read tool when their contents are needed; do not claim to have inspected a file before reading it.
```

#### Token 影响

只要 `read` 可见，每次请求就包含这一个固定句子。提交路径仅产生其所在普通用户消息的数据相关开销；补全候选不增加 token。

#### KV Cache 影响

只要文本与 agent 的 `read` 可见性不变，该 section 就保持前缀稳定。增加或移除 `read` 的作用域变化可能从该 section 起使复用失效。

### 手动调用 skill

#### 模型看到的内容

对于用户可调用的 `/skill:<name> [instructions]`，斜杠输入本身会被替换为一条普通用户消息，其中包含已加载的 skill 正文、可选的提供方资源基址行与末尾指令。资源行与末尾指令不存在时会省略。未知、不可用或不允许用户调用的 skill 只产生本地提示。被接受的调用采用下列形式：

##### Skill 消息

```markdown
<skill name="<name>">
<resource-base-line>

<skill-content>
</skill>

<instructions>
```

#### Token 影响

完整的已加载 skill 正文、可选资源行与指令均为数据相关内容，并保留在历史中直至被 compaction 遮蔽。查找失败不增加模型 token。

#### KV Cache 影响

被接受的调用是追加式用户消息后缀，会保留此前可复用的前缀。不同的 skill 内容或指令只改变这个新后缀。

### 会话引用提交

#### 模型看到的内容

组合了可选 session-reference resolver 时，提交已识别的 `@session` 引用会原子地接纳人类消息，并紧随其后接纳 resolver 生成的被引用会话上下文。快照格式与边界由 [`dsh-session-reference`](../../context/session-reference/README.md) 持有。补全候选与引用加载错误只留在 TUI 本地。

#### Token 影响

提交文本与有界的被引用会话快照均为数据相关内容，并保留在目标历史中直至被 compaction 遮蔽。不含引用的提交只有普通用户消息自身的开销。

#### KV Cache 影响

接纳的人类消息与上下文消息扩展现有历史，因此更早的可缓存内容仍可复用。不同的引用捕获只改变新后缀。

## 已知限制与暂缓事项

- **需要真实终端**：stdin 与 stdout 都必须是 TTY；管道与纯自动化用途应使用 headless 或 ACP 入口。
- **图像使用文本占位符**：图像块会渲染为持久、终端安全的元数据，而非终端图形。
