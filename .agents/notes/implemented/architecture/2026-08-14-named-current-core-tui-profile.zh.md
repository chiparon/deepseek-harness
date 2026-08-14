# Agent Note: 具名的当前核心 TUI profile

Status: implemented

[English](2026-08-14-named-current-core-tui-profile.md) | 中文

## 问题

此前的终端前端因不再拥有已交付的组合而从 DeepSeek Harness 中移除。原样恢复那份源码也会恢复已经过时的所有权：由启动器选择固定会话、通过进程替换实现恢复，以及耦合到旧 agent、交互、skill 和模型 API 的适配层。但继续缺少该包同样会失去有用的本地交互表层，而当前 master 已具备显式 profile 组合包和稳定的提供方无关服务，足以承载缺失的部署。

终端还需要单一的并发与拆卸约定。Cordis 事件、agent 事件、inbox 通知、计时器、键盘输入、modal 交互和异步会话扫描都可能并发完成。如果让这些生产者直接修改 pi-tui 组件，事件顺序、关闭流程和终端恢复就会取决于回调时序。

## 决策

**TUI 以具名的 `@deepseek-ai/dsh-tui` profile 组合包重新交付。** `packages/bundle/tui/cordis.patch.yml` 组合在 `@deepseek-ai/dsh-base` 之后；内置 `tui` profile 模板严格由 base 与该组合包构成。patch 挂载 TUI 启动参数解析器、prompt 字段注册表、会话引用与投影支持、问答工具、Code Mode runtime、存储、tmux 上下文，以及一条 TUI runtime 配置行。`dsh --profile tui` 创建全新会话，`dsh --profile tui --resume <id>` 恢复会话。帮助与非法参数不会激活终端配置行。

**所有面向模型与持久化的行为都由当前 master 持有。** profile 使用 Loader 的依赖拦截器，仅在组装树稳定后激活 TUI；随后 runtime 调用当前 `AgentRegistry.create` 或 `AgentRegistry.resume`，在尚未发布的 agent setup 作用域安装 `ModelSelection`，并精确持有返回的 `AgentHandle`。TUI 消费当前 session 事件、append-origin 历史、`Agent` inbox/status API、`ToolRegistry` 的 agent-scoped 定义与展示视图、`UserQuestionService`、`UserApprovalService`、`CommandService`、`SkillRegistry`、`SessionReferenceResolver`、`SessionQueryEngine`、token-meter 投影与 Cordis effect 生命周期。它不定义另一套 agent loop、会话格式、工具线协议、权限策略或模型请求协议。

**会话在进程内切换，并精确对应 handle。** `/resume` 先准备替代 root，在提交点重新确认同一个旧 handle 仍是当前且处于 idle，再释放旧聊天界面及其精确 handle，最后在同一个进程终端上挂载新聊天界面。准备失败或提交前提不成立时会释放替代项并保留旧通道。它既不改变进程 cwd，也不调用 `execve`；workspace 行为来自恢复后的 session 与当前工具/session 约定。终端卡片 presenter 的相对 cwd 会在 UI bridge 处以该会话 workspace 为基准解析。

## UI 执行与生命周期

一个硬性有界的 `UiMessageQueue` 是异步基础 UI 边界。session、agent、inbox、键盘、计时器与异步会话引用完成项向单个 reducer 发布类型化消息；该 reducer 持有 transcript、editor、status 与 render 变更。连续的 session 通知占用一个尾部区间，reducer 按序号从只追加 session 日志追赶；任何插入其间的语义消息都会封闭该区间，从而保持 FIFO。必需语义消息溢出时，TUI 会失败关闭，而不会分配无界生产者等待项；render 与 status tick 使用显式键合并，并允许丢弃。modal overlay、模型/恢复选择器、问题与审批仍由 effect 作用域内的 controller 持有，并通过各自服务约定完成，而不虚构所有 widget 都归基础 reducer 管理。Code Mode 子调用的开始/结果事件走同一条当前工具 presenter 路径，并通过 `subCallId` 关联。

聊天界面只重建 append-origin 的人类 transcript 状态，并在持久日志位置表示 compaction。文本与 reasoning 以 Markdown 渲染，图像显示为仅含元数据的占位信息，未知或失败的工具 presenter 回退为终端安全的通用输出。所有不可信显示源在进入支持 ANSI 的组件或终端标题前，都会经过控制字符转义。

TUI 持有终端获取与恢复。关闭时依次停止输入和事件生产者、关闭并排空已经接纳的 UI 工作、取消或结算 overlay/问题/审批、在恢复终端前释放自有 handle、排空终端输入，最后停止 pi-tui。每个拆卸阶段都会记录失败但不跳过后续阶段，因此较早的 listener、effect、handle、overlay、drain 或 stop 错误也不会阻止终端恢复和进程退出报告。审批只认领当前已挂载 TUI 精确持有且仍存活的 root，并提供单次允许或拒绝；策略仍由 `dsh-user-approval` 持有。Cordis effect disposal 持有扩展 overlay，避免排队工作超出提供方生命周期。

## 历史参考边界

删除前官方 TUI 在 `10bb9cb` 的父提交附近提供行为与集成清单：transcript 渲染、命令、模型与恢复对话框、问题、自动补全、工具卡片、计时、状态、palette、终端快照与防御性终端处理，都会在当前服务仍能表达时按功能逐块移植。它的启动器、固定会话所有权、旧 agent/session 适配层与进程 re-exec 恢复路径不会返回。

Rust `soongenwong/claudecode` 项目仅作为 event loop 所有权、reducer/组件分离、终端 guard、键盘路由、异步到 UI channel、Markdown/diff 渲染和渲染性能的工程参考。没有从中复制源码、资产、agent loop、会话编码、工具协议或权限模型。

本决策满足已归档的 [TUI 包移除决策](../../archived/simplification/2026-08-04-remove-tui-package.md) 所记录的重新引入条件：前端现在具备具名的已交付 profile、包边界、具体交互提供方，以及组装后的生命周期/transcript 验收。移除记录作为历史归档，而不是被改写成自己的反面。

## 验证

包级覆盖包括启动参数解析、profile 组合、append-origin 回放与实时事件、模型和会话选择、问题与精确 root 审批、有界 UI 队列、presenter 与 Code Mode 卡片、终端安全内容、overlay、prompt 渲染、组件缓存和终端快照。组装后的 CLI 覆盖验证：帮助不会获取终端、非 TTY 会拒绝启动、profile 可解析、真实 PTY 下的启动/退出/中断/失败恢复，以及组合配置形状。TypeScript build、workspace 约束、Cordis 配置源码面检查、Knip、lint、文档同步、翻译配对、归档 seal 和 diff hygiene 共同作为包与组合集成门禁。

## 考虑过的替代方案

**原样恢复被删除的包和启动器。** 不采用，因为这会再次让历史 agent/session/交互 API 成为权威，复制当前生命周期所有权，并仅为一个 UI 恢复进程替换。

**实现 Rust 参考项目的应用模型。** 不采用，因为其 UI 工程思想可以与领域模型分离。引入其中的 agent loop、会话或工具表示、权限行为，会分叉当前 Harness 约定，并在两个方向都制造迁移工作。

**把 TUI 保留为未交付的可复用 UI 包。** 不采用，理由与旧包被移除时相同：没有具名组合，包级测试就无法证明 Loader 顺序、精确 root 所有权、启动诊断或真实终端清理。

**允许每个回调直接修改并渲染。** 不采用，因为回调完成顺序会直接变成 UI 状态顺序，重复事件会引发不必要的渲染，拆卸也无法建立“此后不再有生产者触碰已恢复终端”的时点。

**把审批策略放进 TUI。** 不采用，因为 UI 只是当前交互服务的回答方。策略属于 approval 服务，并继续供其他表层复用。

## 后果

DeepSeek Harness 再次交付本地交互式终端表层，并以显式 profile 运行在当前核心服务之上。该包包含体量可观的前端和打过补丁的 pi-tui 依赖，因此事件/生命周期测试与真实 PTY 验收会持续构成维护成本。作为回报，当前核心约定获得第二个组装后的交互式消费方，终端拆卸只有一个所有者，恢复不再替换进程，未来 UI 工作也能在不发明平行 agent、持久化、工具或权限语义的前提下改变展示。
