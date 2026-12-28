/**
 * 模型侧工具 `team_orchestrator` 的动作参数提取。
 *
 * 不同宿主/桥接层可能把参数以三种形态送进 `execute`：
 *   1. `{ action, args: { draft | preset_id | name } }` —— 协议文档形态；
 *   2. `{ action, args: "<JSON 字符串>" }` —— 桥接层把 json 类型参数序列化后的形态；
 *   3. `{ action, draft | preset_id | name }` —— 桥接层把 `args` 平铺进工具参数的形态。
 *
 * 旧实现只认第 1 种，后两种会静默变成 `{}`，表现为
 * 「团队草稿至少需要一名成员」「缺少 preset_id 或 name」这类误导性报错。
 */
export function extractToolInput(rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {}
  const nested = args.args
  if (typeof nested === 'string') {
    try {
      const parsed = JSON.parse(nested)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {
      // 非法 JSON 字符串时回退到平铺兜底，让后续动作给出明确错误
    }
  } else if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    return nested
  }
  const flat = { ...args }
  delete flat.action
  delete flat.args
  return flat
}
