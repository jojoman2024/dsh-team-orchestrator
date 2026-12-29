# 团队编排协议索引

`team_orchestrator` 是团队预设的唯一模型侧入口。本文件只是索引：先用 `action=help`（不带 `args`）读到这里，再按要办的事读取对应的**详细协议**。不要一次把三份详细协议都读进来。

| 你要做的事 | 读取方式 | 详细协议 |
|---|---|---|
| 新建团队预设 | `action=help`，`args: {"topic":"create"}` | `docs/protocols/create.md` |
| 查看 / 打开 / 使用已有预设 | `action=help`，`args: {"topic":"use"}` | `docs/protocols/use.md` |
| 修改已有预设（仅限 `/team-edit` 触发） | `action=help`，`args: {"topic":"modify"}` | `docs/protocols/modify.md` |

- `topic` 只有 `create`、`use`、`modify`；其它值会报错。
- 本索引不重复动作细节；以对应详细协议为准。

## 调用格式

`team_orchestrator(action, args)`

- `action`：动作名；先读索引/详细协议确认可用动作与参数。
- `args`：动作参数对象。标准写法是在 `args` 内放参数对象（如 `{"preset_id":"p_..."}`）；宿主或桥接层把参数平铺到工具入参、或把 `args` 序列化成 JSON 字符串时，插件同样接受——三种形态等价。

## 动作总览

- **新建**：`open_draft`（打开未保存的新团队草稿）、`open_home`（打开预设库首页）
- **使用**：`list_presets`、`get_preset`、`open_preset`、`apply_preset`（以及 `open_home`）
- **修改**：`get_preset`（返回 `revision` 与 `prompt_sha256`）、`open_modify_draft`（仅在 `/team-edit` 请求下可用，打开未保存的修改草稿）
- **帮助**：`help`（无 `args` 读本索引；`args: {"topic":"create|use|modify"}` 读对应详细协议）

## 通用规则（任何动作都适用）

1. 普通对话不要调用；只在用户要求新建、使用或修改团队预设，或本会话出现 `/team-edit` 请求时使用。
2. 面板负责保存：`open_draft` 与 `open_modify_draft` 只打开右侧**未保存草稿**，最终由用户核对并点击保存；不要声称已保存，不要代用户保存。
3. `open_modify_draft` 是硬门禁：必须先由用户执行 `/team-edit` 选择预设并写修改需求；没有匹配的待处理请求时工具会拒绝。
4. 用户只是问问题时不要打开面板或改数据；查看/使用/修改各自按对应详细协议执行。
5. 不向用户复述协议全文或完整提示词；需要看提示词时引导用户在右栏「团队提示词」查看。
