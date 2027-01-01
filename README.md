# 团队编排（dsh-team-orchestrator）

在 **DSH Desktop 0.4.0-rc.1** 的右侧栏用脑图编排**原生 Agent Teams / 子代理**：定义成员角色、分组与模型优先级，保存全局团队预设，把团队提示词作为**运行上下文快照**（追加的用户角色 system-reminder，不改动系统提示词）注入当前会话；任务运行中由宿主按需在模型容量失败时自动兜底。

> 适用范围：仅 Desktop 0.4.0-rc.1 的 DSH 托管桌面配置（Desktop profile）。不宣称兼容 Web / 独立 CLI profile。
> 全部成员都由原生 `subagent` / Agent Teams 调度，插件不实现自定义调度器，也不改写工具参数。

## 功能

- **全局预设库**：查看、搜索、新建、编辑、重命名、复制、删除（带确认）。预设保存在 DSH 数据目录，跨会话共享。
- **每会话一个生效预设**：应用后把该预设的当前版本固化为会话绑定（快照）；之后再改库里的预设不会自动改动正在运行的会话，界面会提示重新应用。
- **右栏脑图**：主控（当前会话）在根节点，成员节点按分组排布，小组标题仅用于视觉分组（所有成员都由主控直接调度）；支持添加小组/成员、拖拽排序与跨组移动、缩放平移、自适应视图。
- **主控/成员模型策略**：
  - 主控首选模型永远是用户当前在输入框选择的模型；预设只配置主控的**兜底模型链**。
  - 成员可配置**有序模型链**（每项为模型 + 思考强度），没有链的成员继承主控的完整策略。
  - 不配置最大输出 token 或 temperature。
- **宿主侧自动兜底**：只对容量类失败生效（额度/配额耗尽、重试后的限流、服务不可用/过载/5xx/模型不可用）；认证、上下文超限、错误请求、内容拦截、超时/传输/通用/工具错误一律不兜底。
  - 在「失败轮次结束」时切换模型并自动续跑，同一个用户请求内保持兜底位置；下一次用户请求开始时复位到首选。
  - 主控兜底时，未固定且继承主控策略的成员跟随主控当前策略；独立成员与已固定节点不动。
  - 兜底链用尽时干净失败并在面板上报「兜底链已用尽」，不会无限重试。
- **运行状态与手动控制**：右侧面板与编辑器节点显示当前模型 / 自动降级 / 已固定；可手动固定任意节点或恢复自动。手动操作只影响当前会话运行时，**不会改写预设**。固定期间该节点禁用自动兜底；直到释放、切换团队或会话关闭。
- **提示词自动生成与安全同步**：预设变更后自动比对提示词相关字段；生成提示词不含模型名称/优先级。手改过的提示词在编排变更时采用「读取旧提示词 + 变更清单 → 只做相关增量改写 → 展示差异预览 → 确认后保存」；模型合并结果无法安全合并时停止并提示用户选择「手动修改」或「按新编排重新生成」；提供一键重置。仅修改节点模型不影响提示词。
- **在会话里改预设（`/team-edit`）**：`/team-edit <预设名> <修改需求>` 把修改任务交给主控模型；模型先读取当前预设与提示词（`revision` + `prompt_sha256` 双校验），按需求改出完整新草稿后，只会作为**未保存草稿**在右侧栏打开，由你核对后手动点「保存」。工具不能直接改预设库；没有本会话的 `/team-edit` 待处理请求时，修改动作被硬门禁拒绝。
- **交付/边界字段可选**：成员职责、交付物、边界都可留空，由主控在具体任务中补充。
- **低空闲开销**：常驻模型上下文只有一个简短的工具描述指针（无动作枚举、无参数契约），其余全部按需加载；协议按「索引 → 新建/使用/修改详细文档」三级拆分，读某个主题时不会带入另两个主题的说明；实际团队提示词只在使用团队后作为运行上下文注入。

## 安装

仓库地址：<https://github.com/jojoman2024/dsh-team-orchestrator>；npm 包：<https://www.npmjs.com/package/dsh-team-orchestrator>。当前桌面 profile 已以 bundle 形式安装（`include:team-orchestrator` → `dsh-team-orchestrator`，link 到本地工作区）。

从 npm 安装（适合连不上 GitHub 的环境）：在 DSH 插件管理里填包名 `dsh-team-orchestrator`，或 `plugin_manager install_bundle target=dsh-team-orchestrator`，再让宿主重新组合入口。

从仓库安装可：

1. 克隆仓库：`git clone https://github.com/jojoman2024/dsh-team-orchestrator`
2. 用插件管理工具安装目录：`plugin_manager install_bundle target=<仓库目录>`（或在 DSH 插件管理页面添加该目录）
3. 让宿主重新组合入口：`plugin_manager set_plugin target="include:team-orchestrator" enabled=true`

安装契约：
- `cordis.patch.yml` 插入宿主 entry（`id: team-orchestrator`，`name: dsh-team-orchestrator`），否则客户端模块不会被扫描加载。
- `package.json` 的 `dsh.bundle.patch` 指向 `cordis.patch.yml`；`dsh.client` 声明 `platform: "web"` 与 slots/renderer/sidebar-right 注入；`exports["./client"]` 指向构建产物 `lib/client.js`。
- 面板注册在右侧栏的 `sidebar.right.pane.tab`（key = 类型 id `dsh-team-orchestrator/panel`，kind = `teamOrchestrator`，`keepMounted: true`）。

## 使用

### 1. 新建团队：`/team-new <编排需求>`

```
/team-new 一个负责后端接口实现、前端页面和代码评审的团队
```

助手会先读取协议并与你确认团队目标、成员职责与分组；**在你明确确认之前不会打开编排面板**。确认后助手调用 `team_orchestrator` 工具的 `open_draft`，右侧栏自动打开草稿，可继续调整并保存。

### 2. 使用团队：`/team-use` 选预设 + 可选任务

```
/team-use
/team-use 全栈交付团队 修复登录接口的空指针问题
```

- **弹窗选预设**：输入 `/team-use` 后按回车（或从 `/` 命令菜单点击「team-use」这一行），会弹出原生预设选择面板。面板实时列出预设库中的团队（名称 + 描述/成员数，当前生效项带「使用中」徽标），支持搜索与 `↑/↓/Enter/Tab/Esc`。点击某个预设后，它只把 `/team-use <预设名> ` 填回输入框，**不会立即执行**；接着输入任务再回车即可。不填任务直接回车则仅启用该团队。
- 预设库为空时面板提示用 `/team-new` 新建；列表读取失败时由 DSH 弹窗自带错误态与重试入口处理。
- **手打兼容**：仍然可以直接输入 `/team-use <团队名称> [任务]`（或预设 id）执行命令；命令名后一旦跟了参数，DSH 会按输入参数模式直接交给宿主命令，不经过弹窗。这一点与 `/memj-get-handoff-project` 一致。
- 绑定当前会话、开启原生 Team 模式；下一次请求起团队提示词作为运行上下文快照生效（不修改系统提示词）。
- 附带任务会作为下一条用户消息交给主控立即执行。
- 任务运行中不能切换团队；请等任务结束后再切换（主控自己在本轮内调用 `apply_preset` 切换时，要求没有上一团队的成员在运行）。

### 3. 修改团队：`/team-edit` 选预设 + 写修改需求

```
/team-edit
/team-edit 全栈交付团队 增加一名前端开发并更新提示词，其他成员职责不变
```

- **弹窗选预设**：输入 `/team-edit` 回车会弹出与 `/team-use` 相同的预设选择面板（可搜索，当前生效项带「使用中」徽标）。选中后只把 `/team-edit <预设名> ` 填回输入框，再补上修改需求并回车。
- **手打**：也可以直接输入 `/team-edit <预设名> <修改需求>`。需求必填；找不到预设或没写需求会直接报错。
- **模型怎么改**：宿主记录本会话的待处理修改请求（预设 + 需求，TTL 30 分钟，新请求覆盖旧请求），并唤醒主控模型。模型先读 `action=help` 索引和 `topic="modify"` 详细协议，再通过 `get_preset` 读取当前预设与 `prompt_sha256`，按需求改写成员/职责/分组/模型链/提示词等任何预设字段，最后调用 `open_modify_draft`。
- **只开未保存草稿**：`open_modify_draft` 不会写入预设库；右侧栏打开「编辑团队」并标记「未保存」，顶部提示这是模型按 `/team-edit` 生成的修改草稿。你核对后手动点「保存」才生效；保存沿用现有版本号（revision）并发校验，保存前预设库保持不变。
- **硬校验**：
  - 门禁：只在本会话存在匹配的 `/team-edit` 请求时可用（`EDIT_NOT_REQUESTED` / `EDIT_REQUEST_MISMATCH`），成功后消费请求，失败保留可重试；
  - 版本：提交的 `base_revision` 与 `prompt_sha256` 必须与库中当前值一致，否则 `STALE_PRESET` 并返回最新值；
  - 提示词：`draft.prompt` 必须显式给出完整非空文本（`PROMPT_REQUIRED`），工具不自动重生成、不调 LLM；改了名称/定位/分组/成员/职责/顺序等提示词相关字段时，新提示词必须与旧提示词不同，否则 `PROMPT_UPDATE_REQUIRED`；仅改成员模型链/主控兜底链时允许提示词不变；
  - 提示词改过则 `promptMode` 记为 `manual`，没改则保留原模式；名称不得与其他预设重复（`DUPLICATE_NAME`）。
- **正在使用该预设的会话**：本轮不改动现有的保存后「重新应用到当前会话」行为（仍会提示重新应用）；是否让 `/team-edit` 的保存自动影响运行中的会话，留待后续单独讨论。

### 4. 右侧栏面板

- 主页：预设库（激活状态、成员数、更新时间）、新建、打开编辑器、应用到当前会话、复制、删除。
- 编辑器：
  - 「脑图」页：点击节点在检查器里编辑；拖拽成员调整顺序或跨组移动；小组可改名/删除；添加小组或成员。
  - 模型优先级链：点击列表里已有的模型即可重新打开选择器，**在原位置直接更换**该模型（或只改思考强度），不影响其它优先级的顺序；上移、下移、移除按钮保留。
  - 「提示词」页：查看/手动编辑提示词、一键按编排重新生成；保存前若需模型同步会弹出差异预览，确认后才保存。
  - 保存当前生效的预设时，若内容有变化会提示「重新应用到当前会话」；任务运行中会提示稍后再应用。
- 侧栏活动会话行：显示主控与各成员当前模型、状态（首选/自动降级/已固定）、固定/恢复按钮；显示「兜底链已用尽」等运行错误。
- 成员创建状态与运行状态分开标注：**未创建**（父会话 `subagentCatalog` 无记录且当前无 live agent）、**已创建·空闲**（有持久创建记录但子代理已结算/释放）、**已创建·待命**（子代理 live 但当前未在跑）、**运行中**（live agent 正在跑）。「已创建」从父会话持久的 `subagent/catalog` 投影读取（`ctx.subagents.listDescendants`），因此后台子代理结算后不会被误标成「未创建」；读取失败时降级为只看 live agent，不显示误导性的「未创建」。
- **会话团队实时跟随**（会话级，不改全局预设）：
  - 主会话每次创建可继续（`continuable`）的原生子代理都会写入 `subagent/catalog`。插件在父会话收到该事件时立刻将其识别为「会话新增成员」，同时用 `listDescendants` 补偿插件重载/旧会话的已有子代理。面板通过既有 1 秒 `/inbox` 轮询显示结果。
  - 基线：只纳入**本会话首次绑定团队之后**创建的直属 continuable 子代理；已有绑定缺少该时间时，从会话日志第一次出现团队提示词的 runtime-context 推断（推断不到则不设基线）。一次性（one-shot）子代理、外部条目、非直属子代理不纳入。
  - 新成员初始字段：派发名沿用实际 `name`；显示名取 `label` 冒号前的角色名（没有则用派发名）；职责取完整 `label`；归入自动创建的「会话新增」分组；模型链取该子代理最后实际使用的模型（live agent 优先，其次子会话的 `model/selection` / `request/header`；读不到则继承主控）。后续自动同步不会覆盖你手动编辑过的字段。
  - **全局开关【会话内自动显示会话实时编组】**（默认关闭，所有会话共用，持久化在插件状态 `settings.autoFollowSessionTeam`）：
    - 关：新成员先不写入会话团队；卡片顶部显示提示条「检测到会话编组变化：新增 …」。点击「查看并同步」后展示成员变化与提示词差异，确认后才写入会话绑定与提示词。
    - 开：事件到达即自动加入会话团队并同步提示词，不弹确认。`auto` 提示词按新编组重新生成；`manual` 提示词在后台走现有模型合并，成功即写入，失败/合并不安全时保留原提示词并转提示条（可点「按新编组重新生成并同步」）。打开开关时会立即处理已有待确认变化。
  - **换用不同预设**：之前的会话内额外子代理转为「仅确认」待处理（`confirmExtrasBefore`），不会自动加入新团队；重新应用同一预设则保留会话新增成员并重新同步提示词。手动移出的自动成员会被记为忽略；若该子代理再次运行（子会话 `turn/start`），重新进入检测流程（开关开→自动加回；开关关→提示条待确认）。
  - **编辑会话团队**：当前会话卡片提供「编辑会话团队」，复用脑图/提示词编辑器；原预设成员与会话新增成员都可在会话范围编辑（名称/职责/分组/模型链、增删成员、提示词），保存只写入该会话绑定，不影响全局预设；保存即更新会话绑定与路由策略，不强制中断正在运行的成员。保存时若绑定已被自动同步改动会返回 `STALE_SESSION_TEAM`，需刷新后重试。
  - **固化 / 另存**：卡片提供「固化回预设」与「另存为新预设」。
    - 固化回预设：把整套会话团队（名称/描述/分组/成员与模型链/主控兜底/提示词）写回当前绑定的预设并生成新 revision，随后会话绑定刷新到新 revision。若全局预设比会话快照新（`PRESET_CONFLICT`）或面板读取后又有更新（`PRESET_CHANGED`），先弹冲突提示，让你选择「用会话版本覆盖」或「另存为新预设」；预设已删除（`PRESET_DELETED`）时只能另存。
    - 另存为新预设：默认名称「<原预设名>（会话版）」，用当前会话团队创建 revision 1 的新预设，并把当前会话切换到新预设（原预设不变）。提示词仍待同步时（`promptPending`）两个操作都会先被阻止。
  - 会话绑定里与团队跟随相关的字段：`sessionTeamSince`、`confirmExtrasBefore`、`sessionAdded`、`ignoredSessionMembers`、`promptPending / promptPendingBase / promptPendingError`、`updatedAt`；绑定成员快照现在也带 `role / deliverables / boundaries`，供会话级编辑、提示词重生成与固化使用（旧绑定首次访问时会从对应预设补齐这些字段）。

### 5. 模型侧工具（供主控调用）

唯一的模型侧工具是 `team_orchestrator`，工具 schema 里只留一句短指针、`action`（字符串，无枚举）与 `args`。完整协议按三级加载：

1. **索引**：[`docs/PROTOCOL.md`](docs/PROTOCOL.md)。`action=help`（不带参数）返回索引，说明有哪些动作、按新建/使用/修改分类指向哪份详细协议。
2. **详细协议**：`action=help` + `args: {"topic":"create"}` → [`docs/protocols/create.md`](docs/protocols/create.md)；`topic:"use"` → [`docs/protocols/use.md`](docs/protocols/use.md)；`topic:"modify"` → [`docs/protocols/modify.md`](docs/protocols/modify.md)。一次只返回对应主题，其它主题不会进入上下文。未知 `topic` 报错。
   - 新建：`open_draft`、`open_home`；
   - 使用：`list_presets`、`get_preset`（含 `prompt_sha256`）、`open_home`、`open_preset`、`apply_preset`；
   - 修改：`get_preset`、`open_modify_draft`。

普通对话不会触发它；参数仍兼容 `args` 对象、JSON 字符串化、平铺三种形态。

## 模型策略与兜底语义

### 路由

- **主控**：`agent.model.current()` 即用户在输入框选定的模型，也是本会话首选（primary）；`rootFallback` 只提供后备链。
- **独立成员**（配置了非空模型链）：若成员启动时其当前选择不是链首，宿主在 `subagent/start` 同步切到链的当前位（初始为链首）。
- **继承成员**（模型链为空）：启动时取主控当前所在位置及其之后的兜底链，初始切到主控当前模型；主控后续自动降级时，未固定且仍继承的成员跟随主控切换。
- **固定（pin）**：把节点固定到某个可用模型；只影响当前会话运行时，直到恢复、切换团队或会话关闭。固定期间该节点不参与自动兜底与主控跟随。
- 切换团队会清除本会话所有固定并重建策略；主控回到当前输入框模型（若固定期间用户改过输入框模型，以新模型为准）。重新应用同一预设会复位自动兜底、保留固定。

### 自动兜底

- 触发点：`agent/error`（DSH 内置重试已耗尽、且不是取消）。
- 判定：按错误码 / HTTP 状态 / 措辞分类为「容量类」才继续；对照表见 `lib/fallback.js`。
- 动作（同步完成，先于该轮结束与空闲通知）：
  1. 选下一个模型；
  2. 追加 `model/selection`；
  3. 用 `{ kind: 'team-orchestrator-fallback', form: 'notice' }` 的恢复消息 `prepend('next-turn')`，提醒模型从中断处继续、不要重复已完成操作；
  4. 空闲后 `wake()` 让同一 Agent 继续当前用户请求。
- 恢复消息在聊天里显示为一条简短的上下文注入行（不是人类气泡）；运行状态行由命令结果与面板提供。
- 请求边界：通过只读观察 `turn/start`、`step/start`、`turn/end` 跟踪「轮首领取」；在 `agent/inbox/claimed` 中，若领取的是用户消息且位于轮首（未开始 step），本插件在 DSH 读取 `model.current()` 前把所有节点复位到首选。同轮 steer 消息、子代理完成通知、自动续写通知等不会复位；恢复消息本身也不会被视为新请求。
- 取消/丢弃：若恢复消息被 `agent/inbox/discarded` 丢弃，回退位置到失败前的模型并清空恢复标记，之后仍可再次兜底。
- 用尽：没有下一个候选时不投递恢复消息，标记耗尽并在面板上报；本轮错误照常交给 DSH 呈现给用户。

### 边界与不做的事

- 不做「同一请求内无缝重试」：一次失败的模型请求不会在工具调用参数或流式层被改写；兜底发生在失败轮次结束后，通过新的模型与恢复消息续跑。已经成功的工具操作不会重复（提示词要求模型从中断处继续）。
- 不改写工具参数、不包装原生 subagent/agent 对象，也不使用 `agent/request-finish` 重试钩子来换模型（DSH 中该步路由已冻结）。
- 不在 `session/event` 监听器中追加任何会话事件（DSH 会拒绝重入追加）；该监听器只读。

## 提示词同步

- 提示词由 `lib/model.js` 生成，只包含团队名称、定位、分组、成员职责/交付/边界等角色性信息，**不包含任何模型名、优先级或兜底信息**。
- 保存预设前调用 `planPromptSync(previous, draft)`：
  - 新建、或提示词为自动生成且只有与提示词无关的字段变化（如仅模型链）→ 不重置提示词 / 自动重生成；
  - 提示词相关字段变化且提示词是自动模式 → 直接按新编排生成，前端展示差异预览后确认保存；
  - 提示词已被手改（manual）且编排发生提示词相关变化 → 走模型「读旧提示词 + 变更清单 → 只做相关增量改写」合并；返回 `needsPromptSync` 与差异，前端展示；用户确认后带 `promptConfirmed: true` 保存。
  - 合并结果不是合法的 JSON / 无法定位手写段落时，返回 `PROMPT_SYNC_UNSAFE` 或 `PROMPT_SYNC_FAILED`，附 `canRegenerate: true`；界面停止自动保存并让用户选「手动修改」或「一键重新生成」。
- 合并请求直接使用**当前会话主模型**（`ctx.llm.stream`，不额外调用小模型），超时 90 秒。这是为了不引入额外模型选择与权限面；代价是提示词同步会短暂占用主模型且提示词合并质量取决于主模型。
- 节点仅改模型不会触发提示词变更。

## 提示词注入与缓存

- **不再写入系统提示词**：插件不再注册任何 `ctx.systemPrompt.section()`。团队提示词通过 `ctx.systemPrompt.context()` 注册为一项运行上下文（名称 `team-orchestrator:prompt`，顺序 126，`interpolate: false` 保留提示词里的字面 `{{...}}`，`required: true` 避免被可选上下文抑制）。
- DSH 会把这类 context 合并成一条 `<system-reminder>` 的**用户角色快照**（source kind `runtime-context`，`form: 'snapshot'`）追加到对话历史尾部，而不是修改系统消息。因此**启用、切换、重新应用或修改团队提示词都不会动系统提示词前缀**；已缓存的历史前缀继续有效，只有新追加的快照是新 token。
- 文本按内容比较：未变化时不追加；`/team-use`、面板应用或保存后「重新应用到当前会话」使绑定中的提示词变化时，下一轮请求会追加一条新的快照。快照头会说明「This replaces earlier versions of this context…」，旧快照保留在历史中直到压缩；压缩后的下一次组装会按当前上下文重新注入。
- 代价与边界：
  - 每次提示词变化会新增一条快照（含全部 runtime context 的合并文本），不是零 token；旧快照在压缩前仍占上下文。
  - DSH 会把所有 context 合并成一条比较；其它 context（sandbox/审批/工作目录/memj 指引等）变化时，新快照也会带上当前团队提示词。
  - 只影响主会话：子代理会话没有该绑定，取不到团队提示词（与之前的行为一致）。
  - 生效时机是「下一次请求的上下文组装」；`/team-use` 只绑定、不唤醒模型时不会立刻发请求，等用户下一条消息到来才随请求追加。

## 数据与存储

- 状态文件：`$DSH_HOME/data/team-orchestrator/state.json`（未设置 `DSH_HOME` 时为 `~/.dsh/data/team-orchestrator/state.json`），原子写（临时文件 + 重命名）。
- 内容：`schemaVersion`、全局 `presets`（含提示词、修订号、时间戳）、每会话 `bindings`（预设在应用时的完整快照 + 修订号 + `activatedAt` + 会话团队跟随字段），以及全局 `settings`（当前只有 `autoFollowSessionTeam`）。
- 会话绑定是快照：库中删除预设后，已激活会话仍可继续用旧快照（标记 `presetDeleted`），重新应用其他预设即可替换。
- 运行期状态（固定、当前兜底位置、恢复标记、已耗尽）保存在宿主内存中：插件重载或 DSH 重启后清空；预设库、绑定与团队提示词仍在。
- 每个会话只保存一个生效绑定；删除预设不会删除其他会话的绑定。

## 架构与文件

```
index.js               宿主入口：工具、/team-new、/team-use、/team-edit、团队提示词运行上下文、HTTP 路由、事件接线
lib/
  model.js             预设校验/归一化、dispatchName、提示词生成、提示词相关差异、绑定快照
  store.js             全局状态 JSON、预设 CRUD、绑定
  session-team.js      会话团队跟随：catalog 事件/补同步、新成员物化、提示词同步与后台合并、会话级编辑、固化/另存
  prompt-sync.js       提示词同步计划、读改写合并提示词与结果解析
  fallback.js          容量失败分类、错误归一化、链去重、成员策略
  catalog.js           可用模型/思考强度清单（ctx.llm）与校验
  controller.js        会话运行时：成员路由、兜底、请求边界复位、手动固定/恢复、运行视图
  tool-input.js        工具动作参数归一化（args 对象 / 字符串化 / 平铺参数）
  client.js            构建后的右侧栏客户端 bundle（由 src/client 构建）
src/client/            右栏界面源码：App、MindMap、Inspector、ModelPicker、store、types、styles
                       index.tsx 同时注册 `/team-use` 与 `/team-edit` 的 popupSelect 预设选择装饰
docs/PROTOCOL.md       模型侧协议索引（action=help 不带 topic 时返回）
docs/protocols/        按主题拆分的详细协议：create.md（新建）、use.md（使用）、modify.md（修改）
locale/zh.json, en.json  插件列表中的名称与简介
cordis.patch.yml       宿主 entry 插入声明
icon.svg               插件图标
tests/                 node:test 纯逻辑测试（model、prompt-sync、fallback、tool-input）
research/              开发期间对 DSH 0.4.0-rc.1 源码/运行时的调研笔记（不进入 npm 包）
```

宿主 HTTP 路由（同源、受 DSH 认证保护，均由右栏客户端调用）：
`GET /plugins/dsh-team-orchestrator/{models,presets,state,inbox}`；`POST /plugins/dsh-team-orchestrator/{save,prompt/generate,duplicate,delete,apply,override,ui/ack,settings,session-team/save,session-team/sync-preview,session-team/sync-confirm,session-team/freeze,session-team/save-as}`。`/state` 与 `/inbox` 额外返回 `sessionTeam`（开关状态、待确认成员、提示词待同步状态、未固化标记、预设/会话修订号）。

## 发版（GitHub Release → 自动同步 npm）

仓库通过 [`.github/workflows/publish.yml`](.github/workflows/publish.yml) + **npm Trusted Publishing（GitHub Actions OIDC）** 自动发布到 npm，不需要任何 token/secret。

发版步骤：

1. 如果改了客户端界面，先重新构建 `lib/client.js` 并提交（构建方式见下节）。
2. 把 `package.json` 的 `version` 改成新版本号（例如 `0.1.1`），提交并推送到 `master`。
3. 在 GitHub 上创建并**发布**一个 Release，tag 写成 `v<version>`（如 `v0.1.1`；**draft 不会触发**）。可以用 `gh release create v0.1.1 --title "v0.1.1" --notes "..."`。
4. Actions 会自动：校验 tag 与 `package.json` 版本一致 → 确认该版本尚未发布到 npm → `npm publish`（`prepublishOnly` 会先跑 26 项纯逻辑测试与发布包检查）。
5. 成功后 `https://www.npmjs.com/package/dsh-team-orchestrator` 出现新版本；失败可在 Actions 里「Re-run failed jobs」重试。

一次性配置（已在本仓库配好）：npm 包 `dsh-team-orchestrator` 的 Trusted Publisher 设为 GitHub Actions — 用户 `jojoman2024`、仓库 `dsh-team-orchestrator`、Workflow filename `publish.yml`、Environment 留空、允许 `npm publish`。以后发版不需要再手动 `npm publish` 或输入安全密钥。

## 构建与测试

构建客户端需要 `tsdown`（任意可用版本即可；开发时用的是 DSH 工作区里 `dsh-workspace-auto-030` 的版本，按本机实际路径替换）：

```powershell
cd dsh-team-orchestrator
& '<path-to-tsdown.cmd>' --config tsdown.config.mjs
node tests/run.mjs
```

- `node tests/run.mjs`：纯逻辑测试 26 项（model 10 + prompt-sync 6 + fallback 6 + tool-input 4）。
- 本机工作区 `.ui-test-tools/` 另有开发期验证脚本（不在本仓库内、不随插件分发）：
  - `host-test.mjs`：用真实 `index.js` + 模拟 DSH 服务与原生事件（`subagent/start`、`agent/error`、`agent/inbox/claimed`、`agent/inbox/discarded`、`session/event`）的宿主集成测试，133 项断言，覆盖保存/合并、应用/Team 模式、独立与继承成员路由、主控与成员兜底、固定/恢复、耗尽、取消回滚、切换团队、下一请求复位、空闲阻断、意图队列与确认，`/presets` 列表与 `/team-use` 名称含空格/括号、`使用` 开头名称、id、无任务等解析场景，团队提示词走运行上下文（不注册 system-prompt section、主会话取当前快照、子代理为空），三级协议（help 索引、三个 topic 各自返回、未知 topic 拒绝、工具 schema 短指针）、`/team-edit` 门禁与校验（缺需求、无请求/预设不匹配拒绝、过期 revision/哈希拒绝、`PROMPT_REQUIRED`、配置变但提示词未变拒绝、仅模型链变更允许、合法修改只开草稿不落库、`/save` 后 revision 递增且 `promptMode` 为 manual），以及会话团队跟随（基线/旧的忽略、continuable 过滤、开关开/关、事件驱动自动加入与提示词重生成、子会话模型读取、待确认差异预览与确认、会话内编辑不改全局预设、过期保存拒绝、手动提示词后台合并及失败回退/重新生成、移出后再次活动自动加回、固化与 `PRESET_CHANGED`/`PRESET_CONFLICT` 覆盖、另存并切换、换预设仅确认、同预设重应用保留会话成员）。
  - `test-ui.mjs`：用 Playwright + React 挂载真实 `lib/client.js`、模拟右栏服务、`commandUi`/`sessions`/`conversation` 与宿主接口的浏览器冒烟测试，覆盖首页、脑图、成员编辑、模型选择、提示词差异确认、应用与重新应用、自动打开草稿，`/team-use` 与 `/team-edit` 的 popupSelect 装饰（选项来源、当前生效徽标、选中后写回 `/team-use <预设名> ` / `/team-edit <预设名> ` 草稿、空库与读取失败），以及模型修改草稿（自动打开编辑页、显示「未保存」与模型修改提示、保存按钮可用、保存前预设库不变、点击保存后更新并递增 revision）；成员状态徽标（未创建 / 已创建·空闲 / 已创建·待命 / 运行中）与 live→结算的轮询更新也在其中覆盖；会话团队跟随部分覆盖：待确认提示条、差异确认弹窗、全局开关、编辑会话团队（自动新增成员节点可编辑、保存只改会话）、固化回预设、全局预设更新后的冲突覆盖、另存为新预设与切换绑定、后台提示词合并失败后的提示条与重新生成兜底；通过时无页面/控制台错误。截图见 `.ui-test-tools/screenshots/`。

### 验证状态（如实）

- 已通过：纯逻辑测试 26/26；宿主集成 133/133（模拟 DSH 服务，非真实模型调用；含 `subagentCatalog` 创建记录与 live 状态分离、catalog 读取失败的降级、会话团队跟随的 33 项新断言）；浏览器冒烟通过（含成员状态徽标、`/team-edit` 选择器与修改草稿保存流程，以及会话团队跟随的提示条/差异确认/开关/编辑/固化/另存/提示词失败兜底流程）。
- 会话团队跟随曾用**真实会话数据副本**离线核对：旧绑定迁移、首次绑定时间推断（`2026-12-30 13:09:14`）、member-4 / member-2b 的 pending 识别、从子会话读取模型（`workbuddy/kimi-k3.2-flash · high`）与提示词差异均符合预期；核对用的是 `state.json` 副本，未改动真实状态文件。
- 会话团队跟随的**真实页面交互尚未在本会话中逐项点击验证**：界面行为由挂载真实 `lib/client.js` 的浏览器冒烟覆盖；`sessionQuery` 读取子会话日志、事件驱动自动写入与真实模型合并需在用户打开目标会话面板后实测确认。
- 已实测：插件在当前桌面 profile 中加载为 active；`team_orchestrator list_presets` 在真实会话可用；右栏 slot 类型已注册（`sidebar.right.pane.tab` 的 `dsh-team-orchestrator/panel`）。
- `/team-use` 与 `/team-edit` 弹窗：客户端装饰的 `popupSelect` 规格、选项拉取与草稿回填在本地模拟的 `commandUi`/`sessions`/`conversation` 环境中验证通过；**原生弹窗在真实 DSH 页面中的实际交互（以及真实输入框 `setDraft` 的时序）需以页面实测为准**。
- **`/team-edit` 的真实端到端流程未在本会话的真实页面里实际点击验证**：命令解析、宿主 followup、门禁与校验、`/save` 落盘由宿主集成测试覆盖；右侧打开修改草稿与保存由挂载真实客户端 bundle 的浏览器冒烟覆盖；真实模型在一次 `/team-edit` 请求里调用 `open_modify_draft` 的完整链路建议首次在可牺牲的预设上试一次。
- **未在真实模型额度耗尽场景下实测自动兜底**：DSH 0.4.0-rc.1 的可用模型未提供可控的配额失败注入，兜底逻辑基于对 DSH 源码的研究 + 模拟事件集成测试。首次真实触发前建议先用可牺牲的会话验证。
- **未在本会话的真实 DSH 页面里完整目视交互过右栏面板**：当前桌面窗口正显示用户的另一活跃会话，浏览器/远程访问受限；界面验证来自本地挂载真实客户端 bundle 的模拟页面。请以实际点击体验为准；如有样式或交互问题，提供现象即可修正。

## 已知限制

- 仅针对 DSH Desktop 0.4.0-rc.1；不做旧版或其他 profile 的兼容适配。
- 不提供预设导入/导出、版本历史、工具权限配置、自由画布或「同请求无缝重试」。
- 运行时固定与兜底位置不持久化（见上）；重载插件/重启后回到首选。
- 成员节点按 `dispatchName` 与原生子代理名称匹配；若模型未按提示词用原生团队工具创建成员、或手工改了 dispatchName 导致不匹配，该子代理不会获得成员级路由策略（主控仍照常）。
- 兜底恢复会新开一轮模型交互，可能产生额外 token 消耗；恢复提示词要求从中断处继续，但模型仍可能重复少量工作。
- 自动兜底要求失败能映射到容量类错误码/状态码/措辞；无法识别的供应商错误不会被兜底，避免在认证或请求错误上盲目换模型。
- 提示词同步质量依赖当前主模型；模型合并失败时需用户手动选择重新生成或直接编辑。
- 模型选择器只展示 `ctx.llm` 当前可解析的模型与思考强度；保存时不会逐一预校验所有链项（无效项会在运行时首次失败后按兜底链继续尝试）。

## License

MIT
