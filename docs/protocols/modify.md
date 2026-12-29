# 修改团队预设协议（topic: modify）

适用：用户通过 `/team-edit` 选择了预设并写明了修改需求。**修改工具只在这条斜杠命令产生的待处理请求存在时可用**；用户没有执行 `/team-edit` 时，不要尝试修改预设。

## 完整流程（按顺序）

1. 如果你还没读过索引：先调用 `team_orchestrator`，`action=help`；再调用 `action=help`，`args: {"topic":"modify"}` 读取本协议。
2. 用 `get_preset` 读取本次 `/team-edit` 选中的预设（参数 `preset_id` 或 `name`）。返回中包含 `preset`（含当前完整提示词、`revision`）、`prompt_sha256`。
3. **先通读当前提示词**，再按用户的修改需求在原文基础上增删/改写；不要凭空重写一份无关提示词，也不要直接删掉用户手写且需求未涉及的内容。
4. 构造**完整的新预设** `draft`（见下），调用 `open_modify_draft`，带上 `preset_id`、`base_revision`、`prompt_sha256` 和完整 `draft`。
5. 工具校验通过后，只会在右侧栏打开一份**未保存的修改草稿**。告诉用户你修改了哪些地方，并请用户在右侧面板核对后手动点击「保存」；**你尚未保存任何改动**，不要声称已保存。

## 硬门禁与版本校验

- **斜杠命令门禁**：`open_modify_draft` 要求本会话存在 `/team-edit` 产生的待处理修改请求，且其 `presetId` 与提交的预设一致。没有对应请求会返回 `EDIT_NOT_REQUESTED`；预设不匹配会返回 `EDIT_REQUEST_MISMATCH`。一个请求在成功打开草稿后被消费；校验失败不会消费（可修正后重试）。待处理请求 30 分钟内有效；同一会话新的 `/team-edit` 会覆盖旧的待处理请求。
- **修订号（revision）校验**：`base_revision` 必须等于 `get_preset` 返回的 `preset.revision`，也必须等于库中当前 revision。
- **提示词哈希校验**：`prompt_sha256` 必须等于 `get_preset` 返回的 `prompt_sha256`，也必须等于库中当前提示词的 SHA-256。
- 上述任一不一致会返回 `STALE_PRESET`，错误里带 `currentRevision` 与 `currentPromptSha256`。**必须重新调用 `get_preset` 读取最新预设、revision 与提示词**后再修改，不要凭旧副本硬改。
- 如果提交的是旧 revision 或旧哈希，或有人在你读取后改了预设，工具会拒绝；不要继续用旧 `draft` 重试直到重新读取。

## `open_modify_draft` 参数

```json
{
  "preset_id": "p_...",
  "base_revision": 2,
  "prompt_sha256": "<get_preset 返回的 64 位十六进制>",
  "draft": {
    "id": "p_...",
    "name": "团队名称",
    "description": "团队定位/适用场景",
    "groups": [
      { "id": "g_...", "title": "分组标题" }
    ],
    "members": [
      {
        "id": "m_...",
        "name": "成员名",
        "dispatchName": "member-1",
        "groupId": "g_...",
        "role": "职责说明",
        "deliverables": "",
        "boundaries": "",
        "models": [
          { "provider": "...", "model": "...", "reasoningEffort": "high" }
        ]
      }
    ],
    "rootFallback": [],
    "prompt": "修改后的完整团队提示词（从旧提示词出发按需求增删/改写）"
  }
}
```

- 允许修改全部预设字段：名称、定位、分组、成员、成员模型链、主控兜底链、提示词。
- 请保留现有分组/成员的 `id`、`dispatchName` 和 `groupId`（除非需求就是改名/删除/移动）；新增成员需要合法的 `name`、`role`、`groupId`，可省略 `dispatchName` 让系统生成，但若原提示词列出了派发名，请同步更新。
- **必须提交完整的 `draft`**，不能只交差异字段；身份与版本字段由工具从库中覆盖为当前值，不需要你伪造。
- `draft.prompt` 必须是**非空完整新提示词**；工具不会自动生成提示词、也不会额外调用模型。留空或缺失会返回 `PROMPT_REQUIRED`。

## 提示词硬规则

- **总是先读旧提示词，再改**：以 `get_preset` 返回的当前 `prompt` 为原文，按 `/team-edit` 的修改需求增删/改写；保留需求未涉及的段落、措辞和手写内容。
- **提示词相关配置变更必须同步改提示词**：只要改了名称、定位、分组、成员、职责、交付物、边界、派发名、成员/分组顺序等会被提示词体现的字段，提交的 `prompt` 就必须与旧提示词不同；否则返回 `PROMPT_UPDATE_REQUIRED`（错误带结构化 `changes`），要求你先读旧提示词并按需求同步修改。仅修改成员模型链或主控兜底链时，提示词可以保持不变。
- 工具不自动重新生成提示词，也不另调模型合并；**最终提交的提示词就是模型写的文本**。
- 若提示词发生变化，工具会把 `promptMode` 置为 `manual`（避免之后被自动重生成覆盖）；若提示词未变，保留原 `promptMode`。
- 若需求只是改模型链/兜底等技术字段、不影响提示词，仍必须先 `get_preset` 并提交 `base_revision` 与 `prompt_sha256`（硬校验要求每次修改都先读）。

## 校验失败时的处理

- `EDIT_NOT_REQUESTED`：用户没有 `/team-edit` 请求或请求已过期/已消费；请让用户重新执行 `/team-edit`，不要尝试绕过。
- `EDIT_REQUEST_MISMATCH`：当前待处理请求不是针对这个预设；按请求选中的预设修改，或让用户重新选择。
- `STALE_PRESET`：重新 `get_preset`，基于最新提示词重做修改，再调用。
- `PROMPT_REQUIRED`：补全完整的新提示词。
- `PROMPT_UPDATE_REQUIRED`：先读旧提示词，按需求同步更新提示词后重试。
- `DUPLICATE_NAME`：换一个不与其他预设重名的团队名称。
- 字段校验错误（成员/分组/派发名/模型链等）：按错误提示修正 `draft` 后重试。

## 结果

- 成功返回：修改后的草稿已在右侧栏打开，**尚未保存**。请向用户简述你改了哪些字段/提示词的哪些段落，并请其核对后点击「保存」。
- 保存由用户在面板完成；保存后如果该预设正在当前会话生效，是否重新应用由现有界面流程处理，不需要你调用 `apply_preset`。
- 不要通过其它动作改预设库；不要调用 `open_draft` 伪装修改结果。
