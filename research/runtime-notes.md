# DSH 0.4.0-rc.1 runtime notes — per-member model routing, host-side failover, native Agent Teams

Status: **source-read against the installed Desktop runtime, no live probes were run** (task was read-only; profile untouched).
- Installation: `%USERPROFILE%\AppData\Local\Programs\DeepSeek Harness\resources\app.asar\dsh\`
- Version: `@deepseek-ai/dsh-desktop-runtime` **0.4.0-rc.1**; every `@deepseek-ai/dsh-*` package at `0.4.0-rc.1`.
- All paths below are relative to `...\app.asar\dsh\node_modules\@deepseek-ai\`; `file:line` is the **shipped `src/`** (source is present next to `lib/`). Files under `app.asar` are readable with the `read` tool; native `ls`/`cat`/`grep`/`node` do not work on the archive.
- Profile looked at (not modified): `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml` (composed after the `dsh-base` / `dsh-web-app` bundles).

Conclusion up front: **everything the requirement needs is implementable on the host without replacing native tools**: route each member at `subagent/start` with `agent.model.select`; detect terminal model-request failures at the `agent/error` emit event (emitted immediately before `turn/end`, never for aborts, and outside any append boundary); switch with `agent.model.select`; auto-continue the same Agent by prepending a recovery user message to `next-turn` and waking after `whenIdle()`; and enable Team mode per root with `ctx.agentTeams.setEnabled`. **Never append session events from `session/event` listeners** (the store rejects reentrant appends); sticky reset belongs on `agent/inbox/claimed`. Do **not** build fallback on `agent/request-finish` retry or on an `llm/stream` middleware; both were evaluated and rejected below.

---

## 1. Agent model API in 0.4 (Lead and members)

### 1.1 What exists

`Agent` exposes an `AgentModel` (`dsh-agent\src\model-selection.ts:99-122`), attached to the driver in `dsh-agent-loop\src\agent.ts:148`:

| API | Behaviour | Source |
| --- | --- | --- |
| `agent.model.current()` | Returns the selection for the **next step to begin preparation**: `pending ?? lastUsed ?? live AgentOptions`. Detached copy. Read-only; never changes an already-prepared step. | `model-selection.ts:106-111`, `runtime-types.ts:57-65` |
| `agent.model.select({provider, model, reasoningEffort?})` | Appends a durable `model/selection` session event. Equal recorded choice is a no-op; options-only fallback is always recorded. **Callers own validation.** Takes effect at the **next step preparation**. | `model-selection.ts:113-116`, `runtime-types.ts:67-75` |
| `ctx.subagents.selectModel(childId, selection, authority, signal)` | Validated + persistence-confirmed variant for a **local, live-or-cold continuable** child. `authority` = `{kind:'user'}` (trusted host) or `{kind:'ancestor', agent}` (exact live creation ancestor). Cold target is restored for maintenance, selection written, released. | `dsh-subagent\src\index.ts:385-405`, `manager.ts:707-750`; validation `manager.ts:765-777`, persistence `824-845` |
| `ctx.subagents.selectModelByUser(request, signal)` | `@Remote` face of the above, validates against `llm.isModelInCatalog`. | `dsh-subagent\src\index.ts:536-551` |

Notes:
- `select()` does **not** validate the route. `llm.resolveCallConfig(selection, signal)` validates against adapters; `ctx.subagents.selectModel` does it for you (but is async, lock-serialized, and may restore a cold child).
- `agent.model.current()` gives `pending ?? lastUsed`; `lastUsed` is derived from the last `request/header`, `pending` from the latest unconsumed `model/selection` (`model-selection.ts:73-91`).
- Selection survives restart/resume for free: it is a normal session event. A cold-resumed member's `model.current()` reads its own log (`restorationOptions`, `dsh-subagent\src\model-selection.ts:34-52`; `manager.ts:1483`).

### 1.2 Timing — "next step", not "current step", never "same-step retry"

The loop captures the route **once per step**, before assembly and before `agent/pre-step`:

```ts
// dsh-agent-loop\src\agent.ts:291-316  (preStep)
const selection = this.model.current()          // :296  <-- captured here
...
const decision = await this.dispatch.waterfall('agent/pre-step', { ..., modelSelection: selection }, ...)
return { ...decision, assembly, selection, toolStep }   // :316  selection frozen into the PreparedStep
```

- `agent/pre-step` receives the captured selection as data; changing `model` there only affects the **next** step, not this one.
- `agent/request` (deprecated) can adjust controls only; if it returns a different provider/model/effort than the captured selection the loop **throws** (`agent.ts:639-644`). It cannot switch route.
- In `step()`, every retry loop iteration calls `prepareRequest(turn, step, decision.selection, signal)` with the **same** `decision.selection` (`agent.ts:428-437`). `installModelSelection`'s switch notice also uses `payload.modelSelection` (captured), i.e. `model-selection.ts:163-177`.
- ⇒ Switching model inside `agent/request-finish` does **not** change the route of a retry (see §3.3).
- On a model switch between steps, `installModelSelection` (installed by the loop) injects a model-switch notice user-message before the new request (`model-selection.ts:160-181`), and `buildRequest` logs a new `request/header` with `reason:'change'` (`agent.ts:687-695`). Attribution in `assistant/message.source` follows the request's `provider/model` (`agent.ts:570-587`).

### 1.3 Switching the Lead vs a member

- **Lead (root Agent)**: `leadAgent.model.select({ provider, model, reasoningEffort })`. Live object: `ctx.agents.get(sessionId)`.
- **Warm member (live child Agent)**: `childAgent.model.select(...)` — identical mechanics; synchronous, no persistence barrier. Because it appends to the child's own session, it is durable.
- **Cold member / wanting validation+flush**: `ctx.subagents.selectModel(childId, selection, {kind:'user'}, signal)`.
- For both Lead and member the selection must change **before the next step's `model.current()` read**: in practice either in the `agent/error` emit (scheduled fallback, immediately before `turn/end`; see §3.5) or in the `agent/inbox/claimed` emit for the next turn's opening claim (sticky reset; see §5.3). Do not append from `session/event` listeners. At member creation, `subagent/start` is the right moment (before first delivery, §2.4).

---

## 2. Native subagent model assignment

### 2.1 Tool surface in 0.4.0-rc.1

`dsh-tool-subagent` registers one tool per mounted instance (`toolName`, `provider`):

- `subagent` (provider `spawn`, `inheritsParentContext=false`) — **Web/Desktop `standard` preset enables `modelSelection: true, modelDiscovery: true`** (`dsh-web-app\presets\standard.patch.yml:92-98`; same for `cordis`/`ptc`/`sdk-*` presets). Schema then adds optional `provider`, `model`, `reasoning_effort` (`dsh-tool-subagent\src\index.ts:251-265`).
- `subagent_fork` (provider `fork`, `inheritsParentContext=true`) — **no `modelSelection` in the standard preset** (`standard.patch.yml:99-103`), so it exposes **no** route fields. `fork` children share the parent's KV prefix; changing route breaks prefix reuse (doc comment `dsh-base\cordis.patch.yml:439-441`).
- Both call `ctx.subagents.startActivation({ provider, label, name, prompt, parent, agentPreset?, agentOptions?, maxDepth?, signal, delivery:'parent' })` (`tool-subagent\src\index.ts:334-350`).
- Route arguments are checked against the Host setting `subagentModelSelection` (`model-selection-settings.ts:32-71`): when disabled, explicit selection is limited to the parent route; when enabled, only listed `allowedModels` routes (`tool-subagent\src\model-selection.ts:160-175`). The host setting base is mounted in `dsh-web-app\cordis.patch.yml:66` (off by default in the bundle; the user document can enable it). This matters only if you use the model-facing args.

### 2.2 How a child's initial model is actually chosen

Child options are resolved **from the parent's current selection**, overridden by `spec.agentOptions`:

```ts
// dsh-subagent\src\child-agent.ts:75-91
export function resolveChildAgentOptions(parent, requested, childDepth) {
  const selection = parent.model.current()
  ...
  const resolved = { ...selection, maxTokens?, ...requested, subagentDepth: childDepth }
  const routeChanged = resolved.provider !== selection?.provider || resolved.model !== selection?.model
  if (routeChanged && requested?.reasoningEffort === undefined) delete resolved.reasoningEffort
  return resolved
}
```

Then `startLocalNamed` (`manager.ts:377-475`):
1. `agentOptions = resolveChildAgentOptions(parent, spec.agentOptions, childDepth)` (`:390`); `initialModel = requireInitialModel(agentOptions)` (throws `MODEL_UNAVAILABLE` without both provider+model, `model-selection.ts:13-22`).
2. Only if `spec.agentOptions` carried provider/model/effort does it validate via `llm.resolveCallConfig` (`:402-405`). Parent-inherited routes are not re-validated here.
3. `materialize()` → child Agent created through `agents.create/createFromData/resume` with `setup` that appends, in order: `subagent/descriptor`, **`model/selection` = initialModel**, delegated policies, working directory (`manager.ts:1049-1071`). Then `agent/created` serial dispatch fires inside `agents.create` (`dsh-agent\src\index.ts:515-537`).
4. `resident.set(childId, activation)`, observers installed, **`subagent/start` emitted** (`manager.ts:1118-1142`).
5. Only **after** `materialize()` returns does `startLocalNamed` build the first task message and call `submitMaterialized` → `deliver` → `agent.followup(...)` → wake (`manager.ts:456-471`, `1548-1566`, `857-867`).

⇒ The child is idle and has made **no request** when `subagent/start` fires. That is the window for host-side model assignment.

### 2.3 Can we rewrite native tool arguments?

**No — not via a public hook.** Tool execution arguments are snapshotted and deep-frozen before policy (`dsh-tools\src\pipeline.ts:208-214`, `258`); `tools/pre-execute` receives that frozen `exec` and can only allow/deny/ask/cancel using `exec.arguments` (`pipeline.ts:305-348`, `dsh-tools\src\events.ts:18`); `tools/execute` wrappers "may change only `exec.signal`" (`events.ts:20-29`, `pipeline.ts:420-423`). Tool bodies receive frozen args (`contracts.ts:66-70`). `tools/post-execute` only sees results.

Also the `subagent_fork` tool has no route fields at all. Rewriting args would therefore only work for `subagent` and would still need a tool replacement (registering a same-name definition in a nearer scope, or patching `ctx.tools`), which is fragile (composition conflicts, guidance/section duplication, PTC visibility).

### 2.4 Robust hook: `subagent/start`

`subagent/start` payload (`SubagentRunInfo`, `dsh-subagent\src\types.ts:102-116`): `{ runId, provider, parentSessionId, id, local }`. It is emitted synchronously via contained listeners; it fires for **new children and for cold-resumed children** (any non-maintenance `materialize`), always before delivery (`manager.ts:1142`, `restoreTarget` → `materialize` at `1449-1515`).

At that moment:
- `const child = ctx.agents.get(info.id)` resolves (for `local`).
- `ctx.subagents.namesOf(child)` returns `{ self, parent }` from the runtime residency, e.g. `self: "reviewer"` or `"lead"`, `"reviewer/checker"` for nested; root is `lead` (`manager.ts:601-611`, `names.ts`). This does not require the catalog event yet.
- `child.session.header.parentSession === info.parentSessionId`, `origin === 'subagent'`, `delegationDepth` (`child-agent.ts:105-122`).

So: **map `namesOf(child).self` (or direct `self` segment) → preset node → chain; if none, inherit the Lead policy; then call `child.model.select(chain[0])` synchronously.** That append is the newest `model/selection`; `model.current()` at the first pre-step returns it (pending wins). Because it is synchronous, it wins the race against the delivery that follows in the same call stack after `materialize` returns. Do not `await` inside this listener for the selection itself.

Caveat: the listener is `emit` and contained; a throw is logged and swallowed by the subagent runtime (`dsh-subagent\src\lifecycle.ts:39-62`). Wrap your own code in try/catch and log.

Alternative/echo: the parent's `session/event` `tool/call` for `subagent`/`subagent_fork` is appended before the tool runs and carries the raw JSON args (including `name`, `description`, `prompt`) — you can use it for `name` prediction, but `subagent/start` + `namesOf` is later, authoritative, and works for cold resumes. Recommendation: use `subagent/start` only.

### 2.5 Inheritance when the member has no chain

- `resolveChildAgentOptions` already inherits `parent.model.current()` and `maxTokens`.
- For "inherit the Lead's policy (Lead current model + Lead fallback chain)": at `subagent/start`, resolve the tree root `ctx.subagents.rootOf(child)` (the Lead Agent), read the Lead's routing state (current chain position, primary, fallback chain) from your plugin's per-session state and synthesize the member's chain: `[leadCurrentSelection, ...leadRemainingFallbacks]`. If the Lead has no configured chain, `[leadCurrent, ...configuredDefaultFallback]`. Select `chain[0]` on the child. (Also recompute on a cold-resume `subagent/start` if you consider the resume a new request — see §5.)

---

## 3. Failure detection and fallback mechanics

### 3.1 Canonical failure codes (what to match)

`LlmFailure = { message, code, status?, providerRetryAfterMs?, requestId?, traceId?, offloadImages? }`; codes from `dsh-llm\src\error.ts:17-74`, plus arbitrary provider codes normalized at the adapter boundary (`adapter-failure.ts:17-29`). `turn/end` `reason.error` is exactly this structure (`dsh-session\src\types.ts:202-231`; `agent.ts:395-401`).

Provider classifiers:

| Code | Produced when (DeepSeek adapter) | Produced when (pi-ai adapter) |
| --- | --- | --- |
| `QUOTA` | `isQuotaExceededError(detail)` **or HTTP 402** (`dsh-llm-deepseek\src\transport.ts:68`) | `isQuotaExceededError(message)` (`dsh-llm-pi-ai\src\stream.ts:82`) |
| `ACCOUNT_QUOTA` | `dsh-llm-deepseek-account\src\index.ts:58-59` re-labels a DeepSeek `QUOTA` | — |
| `RATE_LIMIT` | HTTP 429 or `type === 'rate_limit_error'` (`transport.ts:69`) | 429 / "rate limit" / `^Throttling error:` (`stream.ts:83,96`) |
| `SERVER` | HTTP ≥ 500 or `api_error` / `overloaded_error` (`transport.ts:72`) | 5xx, `MALFORMED_RESPONSE` stop, schema-enforcement stop (`stream.ts:88,93,98`) |
| `AUTH` | 401/403 or auth/permission type (`transport.ts:67`) | 401/403 (`stream.ts:81`) |
| `INVALID_REQUEST` | 400/413/invalid_request (`transport.ts:71`) | 400/413/invalid request (`stream.ts:86-87`) |
| `CONTEXT_WINDOW_EXCEEDED` | `isContextWindowExceededError(detail)` (`transport.ts:70`) | pi-ai overflow detector (`stream.ts`) |
| `UNKNOWN_MODEL` / `MODEL_UNSUPPORTED` / `NO_ADAPTER` / `INVALID_MODEL_*` / `UNSUPPORTED_REASONING_EFFORT` | route/model resolution: `llm.registration()` throws `NO_ADAPTER` (`dsh-llm\src\index.ts:1023-1027`); `prepareCall` / `resolveCallWithInfo` validate (`index.ts:963-949`); `MODEL_UNSUPPORTED` from listed catalog (`dsh-llm-deepseek\src\listed-catalog.ts:181`) | `PI_AI_ERROR` for unclassified, 404 falls through to `PI_AI_ERROR` (`stream.ts:99`) |
| other `HTTP_<status>` | DeepSeek unknown non-2xx status (`transport.ts:73`) | — |
| `UNKNOWN` | any non-`LlmError` flattened in `agent.ts:396-401` (includes tool failures, coding errors) | same |
| `TIMEOUT` / `TRANSPORT` | pi-ai wording classifier (`stream.ts:49-65`); other adapters may emit | — |

`QUOTA` / `ACCOUNT_QUOTA` are **not** in the default retryable set. Default `llm-retry` normal policy: `maxRetries: 5`, `retryableCodes = [EMPTY_RESPONSE, INVALID_TOOL_ARGUMENTS, RATE_LIMIT, SERVER, TIMEOUT, TRANSPORT]`, backoff 500 ms → 10 s cap, 10 % jitter (`dsh-llm\src\retry-policy.ts:15-26, 91-99, 156-167`). `providerRetryAfterMs` is honored up to `maxDelayMs`; if it exceeds `maxDelayMs` in normal mode, retry is skipped (`dsh-llm-retry\src\index.ts:227-235`). `always` mode retries every failure forever.

**Recommended fallback-eligible set** (match on `reason.error.code`, and optionally `status`):
- `QUOTA`, `ACCOUNT_QUOTA` — capacity exhausted; never retried by default retry policy → fallback immediately.
- `RATE_LIMIT` — eligible **after** llm-retry has done its brief retry (`agent/error`/`turn/end` fire only once retries are exhausted). Optionally also `HTTP_429` (defensive).
- `SERVER`, `TIMEOUT`, `TRANSPORT`, `EMPTY_RESPONSE`, `HTTP_5xx` (500/502/503/504/529), `PI_AI_ERROR` — "model unavailable / overloaded / capacity"; these are retried first by default policy, then fall back.
- "Model unavailable" pre-dispatch: `UNKNOWN_MODEL`, `MODEL_UNSUPPORTED`, `NO_ADAPTER`, `INVALID_MODEL_CONTEXT`, `INVALID_MODEL_MAX_TOKENS`, `INVALID_MODEL_REASONING`, `UNSUPPORTED_REASONING_EFFORT`, maybe `HTTP_404`. Include `NO_ADAPTER` only if chain entries can legitimately name a provider not mounted in this profile; otherwise it masks a config bug.
- **Never fall back** on: `aborted` turns (any reason), `ABORTED`, `AUTH`, `ACCOUNT_SIGN_IN_REQUIRED`, `ACCOUNT_TOKEN_INVALID`, `INVALID_CREDENTIAL`, `MISSING_CREDENTIAL`, `INVALID_REQUEST`, `CONTEXT_WINDOW_EXCEEDED`, `CONTENT_REFUSED`, `MALFORMED_RESPONSE`/`INVALID_TOOL_ARGUMENTS` (model misbehaving, not capacity), `UNKNOWN` (tool failure etc.), `max-tokens`, `blocked`, `interrupted`, `forked`.

Note `llm-retry` runs **inside** a step, before the turn ends. Because the fallback triggers on `agent/error` (and is confirmed by `turn/end`), the "brief retry" requirement is already implemented by DSH's own retry policy for RATE_LIMIT/SERVER/TRANSPORT/TIMEOUT; you do not need to implement retry at all. You only need to ensure the provider config doesn't use `always` mode (that would never end the turn).

### 3.2 Where failures are reported (order matters)

In `ReactLoopAgent.turn()` (`dsh-agent-loop\src\agent.ts:320-426`):

1. Step throws a failure (e.g. `LlmError.fromFailure(finish.failure)` at `:568`, or a `prepareCall` error, or `ToolBatchExecutionError`).
2. `turn()` catch (`:390-411`): computes `turnEnds = { kind:'error', error: failure }` from the `LlmError` (else `{message, code:'UNKNOWN'}`), calls `inbox.returnClaims()`, then `throwError(error)`.
3. `throwError` (`:269-274`) emits **`agent/error`** `{ agent, turn, step, error }` (emit mode, not awaited; listener throws are aggregated/logged by the event bus) and rethrows.
4. `finally` (`:412-419`) appends **`turn/end`** `{ turn, reason }`.
5. `kick()` catch (`:276-289`) contains the error; `finally` sets phase `idle`, emits **`agent/status` `{status:'idle'}`**, and **only then** resolves `whenIdle()` (`:285-287`, `driver.resolve` in `wakeDriver` `:258`).

So the live order is: `agent/error` → `turn/end` (session log) → `agent/status idle` → `whenIdle()` resolves. `agent/error` is the **write point** (its listener runs before `turn/end`, outside any append boundary, so `model.select`/inbox mutation are legal and land before idle). `turn/end` is the **terminal record** (it carries the normalized `LlmFailure`, and is appended before idle), but its `session/event` listener must not append (§3.5); read it for state/cleanup or observe it from `agent/error`. (If the failure happened before any request, e.g. `prepareCall` errors other than `NO_ADAPTER`, `agent/request-finish` is never dispatched, but `agent/error` and `turn/end` still carry the error code.)

Other observers:
- `agent/request-finish` waterfall (`runtime-types.ts:440-459`, dispatch at `agent.ts:496-510`): payload `{ agent, turn, step, attemptId, config, reason, usage?, startTime, endTime, retryPolicy, signal }`. `reason` is the attempt's finish reason (`error`/`aborted` carry `failure`).
- `llm/stream` waterfall (`dsh-llm\src\index.ts:66-79, 1184-1198`): around every stream; `options` is deep-frozen for loop-built requests; adapter failures are converted to a terminal `finish` chunk (`adapterFailureChunk`, `index.ts:1201-1210`).
- `llm-retry` durable events: `llm/retry` (`dsh-llm-retry\src\index.ts:185`), `llm/retry-started` (`:187`); projection key `llmRetry` resets on `step/start`/`turn/end` (`:123-136`).

### 3.3 Is `agent/request-finish` usable for switching? (evaluated, rejected as the switch point)

- Its `RequestFinishAction` is `{ kind:'retry'; beforeResend?: () => Promise<void> } | undefined` (`runtime-types.ts:158`). Returning `retry` makes the loop discard the attempt (logged as `assistant/attempt` if not already) and re-run **the same step's** request (`agent.ts:554-566`). The route is `decision.selection` — already frozen before the step (`agent.ts:428-437`, `639-644`). So `model.select(next)` then `return {kind:'retry'}` still sends to the **old** model; and if you try to change provider/model in `agent/request`, the loop **throws**.
- `llm-retry` itself is implemented on this event (`dsh-llm-retry\src\index.ts:243-248`): it calls `agent.session.append('llm/retry', …)`, waits, then returns `{kind:'retry'}`. Its state is per `(provider, retry policy)` key, reset at `step/start`/`turn/end`.
- Listener ordering: waterfall hooks run outermost-first in registration order; `prepend: true` registers first (`cordis\src\events.ts:121-127, 299-316`). `dsh-llm-retry` is mounted in `dsh-base\cordis.patch.yml:111-112`, i.e. **before** profile-patch plugins, so a plugin registered from `cordis.patch.yml` normally runs **downstream** of `llm-retry` — it is only invoked when `llm-retry` declined to retry (non-retryable code, or retries exhausted). That is actually the "terminal attempt" you want to observe, but you still cannot switch the route for a retry; all you can do is let the turn fail and resume afterward.
- Do not rely on this ordering for correctness anyway; the `agent/error` + `turn/end` route is enough and ordering-independent.

**Verdict:** `agent/request-finish` is not a switch point. Use it only if you need to display/log each attempt; fallback belongs after the failed turn.

### 3.4 Fallback at the `llm/stream` waterfall (hide failure) — evaluated, **not recommended**

Technically possible: a `llm/stream` listener returns an async iterable; it can `for await` over `next()`, and when it sees a terminal `finish` chunk with `reason.kind === 'error'` and an eligible `failure.code`, start another stream for the fallback route (e.g. `ctx.llm.stream({ ...options, provider: fb.provider, model: fb.model })`, with a re-entrancy guard so the listener doesn't wrap its own fallback call) and yield that stream's chunks instead. The loop would then see a normal completed step; no turn error, no parent notification, no settlement race. Why it is still wrong for this project:

1. **Attribution is wrong and durable.** The loop already logged `request/header` with the primary config (`agent.ts:670-695`), and the resulting `assistant/message` gets `source: { provider: request.provider, model: request.model }` from the primary request (`:570-577`). Every replay, export, UI model badge, and token meter would claim the primary model produced fallback output. `agent/request-finish` payload `config` also stays primary.
2. **Replay state corruption risk.** `live.replayState` from fallback chunks is recorded under the primary provider/model source. On a later step, `forAdapter` keeps replay state only when the source provider's adapter is the same adapter being dispatched (`dsh-llm\src\index.ts:1029-1044`); because the source says primary, primary's adapter would receive foreign provider replay state. `INVALID_REPLAY_STATE` exists for exactly this class of failure.
3. **Step selection is still primary.** `decision.selection` remains primary, so the next step re-fails over within middleware again (unless you also call `agent.model.select(fallback)` as a side effect, which then makes the session log say a different model than the request/header of the step that actually ran). The model-switch notice (`installModelSelection`) would be skipped or misplaced.
4. **Prompt/context assumptions are primary.** System prompt, `request/context` (context window, `systemPromptUpdate`), tool projection, and output cap were resolved for the primary route (`agent.ts:713-727`); a fallback model with a smaller context window or different tool-update mode is not accounted for.
5. **Retries stay primary.** `llm-retry` runs on `agent/request-finish` after the step, so its retries still target primary, and the middleware cannot influence that.
6. **Settlement semantics.** If the fallback also fails inside middleware, the error code/attribution are muddled.

Use it at most as a *last-resort* "same-provider alias" trick, not for cross-provider failover. The clean boundary is the turn.

### 3.5 After-failed-turn fallback — recommended mechanics (with the append-reentrancy trap)

**Critical constraint (verified): you cannot append to a Session from inside a `session/event` listener.** `Session.append` rejects reentrant publication (`dsh-session-store\src\index.ts:370-380, 388-426, 461-473`): `entry.appending` is true while `session/event` observers run, and `publicationEntry()` throws `session append cannot reenter while another append is being published`. `session/event` listener failures are contained/logged (`invokeContainedSessionObservers`), so a `model.select()`/`followup()` called synchronously inside a `turn/end` or `turn/start` listener **throws and is silently swallowed by the bus** — fallback appears to do nothing. Any append must happen outside the observer boundary (`agent/error` emit, `agent/inbox/claimed` emit, `subagent/start`, `agent/created`), or be deferred with `queueMicrotask` (microtask ordering below is delicate).

**Recommended trigger: the `agent/error` emit event** (`dsh-agent\src\runtime-types.ts:489-499`, emitted by `throwError` at `dsh-agent-loop\src\agent.ts:269-274`), which fires **before** `turn/end` is appended and **never for an aborted turn** (`turn()` catch does `if (cause !== undefined) throw error` without `throwError`, `agent.ts:390-411`). At that moment `entry.appending` is false, so both `agent.model.select()` and an inbox mutation are legal synchronously.

```ts
// agent/error is an emit event: { agent, turn, step, error }
ctx.on('agent/error', ({ agent, error }) => {
  try {
    const failure = failureOf(error)               // LlmError.failure || {code,status} || {}
    if (!isFallbackEligible(failure.code, failure.status)) return
    const st = state.get(agent.id)
    if (!st || st.exhausted) return
    const next = st.chain[st.position + 1]
    if (next === undefined) { st.exhausted = true; st.recovering = false; return }  // clean failure: no resume

    const prev = currentSelection(agent, st)
    agent.model.select(next)                        // durable model/selection; read at next step prep
    st.position += 1; st.recovering = true
    const msg = createUserMessage({
      content: [{ type: 'text', text: recoveryText(failure.code, next) }],
      source: { kind: 'team-orchestrator-fallback' },   // declare in MessageSourceMap
    })
    agent.inbox.prepend('next-turn', msg)           // prepend so recovery runs before any already-queued input
    st.pendingRecovery = { messageId: msg.id, fromPosition: st.position - 1, prevRoute: prev }
    // phase is still 'running' here; the driver will set idle and resolve whenIdle() next
    void agent.whenIdle().then(() => {
      const s = state.get(agent.id)
      if (s?.pendingRecovery?.messageId === msg.id && ctx.agents.get(agent.id) === agent) agent.wake()
    }).catch(() => {})
  } catch (e) { ctx.logger.warn(`team-orchestrator: fallback scheduling failed: ${String(e)}`) }
})
```

Why this works:
- `agent/error` fires synchronously in `turn()` catch **before** `turn/end`; our `model.select` and `inbox.prepend` append after `inbox.returnClaims()` (so the recovery message is not touched by claim return) and before `turn/end`. Then `turn/end` (error) appends, `kick()` sets idle and resolves `whenIdle()`. Inbox has our message → the subagent settlement watcher sees pending input (§3.6) and does not settle.
- `agent.inbox.prepend('next-turn', msg)` (`runtime-types.ts:95-100`, `inbox.ts:214-225`) emits `agent/inbox/inserted` (pokes the settlement watcher, `manager.ts:1125`) and, while the driver is running/non-aborted, does **not** wake it (`send` is only called for `followup`; `prepend` does not wake). Use prepend rather than `followup`: if the user already queued a new prompt behind the failed turn, `followup` would append our recovery *after* it, so the first recovery turn would claim the human prompt instead and our recovery message would later run as a spurious extra turn. With prepend, our message is `nextTurn[0]` and runs first; the human prompt opens the next turn and resets to primary. (If a new human/`agent-message` is already queued when failure is detected, an alternative policy is to skip recovery entirely and just wake the agent so the new request runs on primary; either way `inbox.prepend`/wake must not leave the driver idle with pending input — see the next bullet.)
- Our `whenIdle()` continuation runs after `kick()` sets idle and resolves `activityDone`; `agent.wake()` (`agent.ts:189-192`) sees `hasPending` and idle → `wakeDriver` → new turn. The same wake also starts any already-queued human message if there is no recovery message. Without this explicit wake, pending messages queued during a failed turn are left parked (`kick` only replays `wakeRequested`, which is false for a normal non-aborted failure, `agent.ts:276-289`).
- The next `turn()` appends `turn/start`; `preStep` claims `nextTurn[0]` and calls `model.current()` → our new selection (`pending`); history includes everything before the failure (the failed attempt was logged as `assistant/attempt`, not on the surface; earlier tool calls/results remain); `installModelSelection` injects the switch notice; the request goes to the fallback model; `request/header` is logged with `reason:'change'` and the fallback config. **Same Agent, same Session, context preserved.**
- Ordering of `whenIdle()` continuations: the settlement watcher is already awaiting `whenIdle()`; it resumes before or after our continuation, but it sees the inbox non-empty (we enqueued before idle), so it enters `'wait'`/`'retry'` and never settles. Our `wake()` then starts the next turn. This depends on the inbox mutation happening **synchronously in `agent/error` (or a microtask queued before the driver resolves)** — not in a `setTimeout`/`setImmediate` or after an `await` of external I/O.
- `turn/start` is a **new turn** and a **new step**; turn-level sticky state (e.g. `max-tokens`) resets. That is acceptable for "failed request ends that step/turn and continue the same agent".
- Recovery message source kind: declare it via module augmentation of `MessageSourceMap` (`dsh-llm\src\message.ts:135-140`, pattern in `dsh-subagent\src\continuation-messages.ts:41-46`, `dsh-agent\src\model-selection.ts:124-128`, `dsh-session-auto-resume\src\index.ts:42-47`). It is a user-role message on the surface, so the model sees "the previous attempt failed; continue" — wanted; it is **not** a human request, so the request-boundary detector ignores it. Do not use `{kind:'user'}`; that would be mistaken for a new human prompt.
- `dsh-session-auto-resume` uses `agent.followup(createUserMessage({ source: { kind: 'session-auto-resume' } }))` for continuation after host restart (`dsh-session-auto-resume\src\index.ts:297-300`) — prior art for the message style (it is not racing a settlement watcher, so `followup` is fine there).

**If you prefer `turn/end` as the trigger** (it also carries `reason.error` in normalized `LlmFailure` form and is 100 % guaranteed to be the terminal record): do **not** append in the listener. Either (a) schedule `queueMicrotask(() => scheduleFallback(...))` from `turn/end` — the microtask was queued during the append, i.e. before `kick()`'s idle transition and before `whenIdle()` resolves, so the inbox mutation still lands before the settlement watcher checks; or (b) observe `agent/error` (recommended, no microtask timing subtlety). Never use `setTimeout`/`setImmediate` for member recovery: the watcher will settle first.

Abort/cleanup: aborted turns (`turn/end.reason.kind === 'aborted'`) never emit `agent/error`, so nothing is scheduled. If a recovery message is already queued (`pendingRecovery`) and then the user cancels (`agent.cancel`) or a parent dispose interrupts: `agent.cancel` clears the inbox (unless `keepInbox`), and the removed message emits **`agent/inbox/discarded`** (`runtime-types.ts:395-402`, emitted after the splice append, so appends are legal there). In that listener (matching `pendingRecovery.messageId`): `agent.model.select(prevRoute)`, `position = fromPosition`, `recovering = false`, `pendingRecovery = undefined`. Watching `turn/end` with `aborted` in `session/event` is fine for setting a flag, but the rollback appends must run somewhere legal (the discarded event or the next `agent/inbox/claimed`). If `keepInbox` was used, the recovery message survives cancellation and runs as a separate turn; treat a turn opened by the fallback source after an abort as stale — either remove it from a later legal hook (e.g. when its claim arrives, `inbox` has no removal API for the claimed message) or accept and document the edge.

Failure extraction helper: `LlmError` exposes `.failure` and `.code` (`dsh-llm\src\index.ts:105-156`); `HarnessError` exposes `.code`; `turn/end` normalizes any non-`LlmError` to `UNKNOWN` (`agent.ts:395-401`). Use the same source facts in `agent/error`:

```ts
function failureOf(error: unknown): { code?: string; status?: number } {
  if (typeof error !== 'object' || error === null) return {}
  const e = error as { failure?: { code?: unknown; status?: unknown }; code?: unknown; status?: unknown }
  if (e.failure && typeof e.failure.code === 'string') {
    return { code: e.failure.code, ...(typeof e.failure.status === 'number' ? { status: e.failure.status } : {}) }
  }
  if (typeof e.code === 'string') return { code: e.code, ...(typeof e.status === 'number' ? { status: e.status } : {}) }
  return {}
}
```

(For tool errors that carry their own `.code`, the allowlist excludes them unless they collide with a model code; `UNKNOWN` and tool codes are not eligible.)

### 3.6 Subagent activation settlement — the real hazard, and how to avoid premature parent dispatch

Key code:
- `watchLocalSettlement` (`dsh-subagent\src\manager.ts:1194-1244`): loops awaiting `agent.whenIdle()`; then under the child lock checks `settlementState`:
  ```ts
  // manager.ts:1252-1261
  if (activation.closing !== undefined) return 'closed'
  if (activation.poke !== observation) return 'retry'
  const inbox = activation.handle.agent.inbox
  if (activation.failureAt === undefined && (inbox.nextTurn.length > 0 || inbox.nextStep.length > 0)) return 'wait'
  return 'ready'
  ```
- `observeLocalFailure` (`dsh-subagent\src\activation.ts:144-157`): sets `failureAt = child.session.seq` on `agent/error`; **clears it when a `turn/end` with `seq >= failureAt` is observed**.
- When `'ready'`: `flushFinalState` → `runMaintenance(() => this.close(activation, () => this.finishDisposal(activation,false)))` (`manager.ts:1211-1242`).
- `finishDisposal` (`:1264-1343`): captures local result, disposes the child Agent handle, releases capacity, calls **`notifySettlement`** (delivers a `subagent-settled` user message to the parent via `sendWaking` → `followup`/`steer`), then emits **`subagent/end`**, then resolves `activation.result`.
- `captureLocalResult` (`activation.ts:207-214`): if `failureAt` is set → `stopReason:'error'`; `endingDiagnostic` adds `Subagent failure (code: …; HTTP status: …)` from the accounting turn's `turn/end` (`:190-197`).
- `createSettlementMessage` (`continuation-messages.ts:141-174`): user message with source `{kind:'subagent-settled', form:'notice', stopReason, senderSessionId}`; "Background subagent X failed before it finished." + diagnostic.
- `epochStopReason` (`lifecycle.ts:80-106`): `completed` only when the accounting turn's `turn/end` is completed (or none) and no dropped unrun work; an **earlier** error turn does not poison the epoch if a later turn completes: `failureAt` was cleared by `turn/end`, and `foldConsumedWork` uses the accounting turn (the last turn that consumed claimed work). (Verified by reading; the consumed-work fold itself lives in `dsh-agent/src/consumed-work.ts` — worth one live test.)

**The race:** If a member's turn ends in error with an empty inbox, the settlement watcher wakes at `whenIdle()`, sees `failureAt === undefined` (cleared by the failed `turn/end`) and empty inbox → `'ready'` → immediately closes and notifies the parent. A plugin that waits for idle and *then* selects a model + `followup`s has already lost: the child handle is disposing (`closing` set), delivery throws `ACTIVATION_CLOSING`, and the parent has been woken with a settlement notice (potentially starting a Lead turn and dispatching work on partial/failed results).

**Therefore, for members the recovery message and selection must be recorded *before idle* — synchronously in the `agent/error` listener (recommended) or in a microtask queued from `turn/end` — not after idle and not via `setTimeout`/`setImmediate`, and not synchronously inside `session/event` (append is rejected there, see §3.5).** With the recommended flow:
- In `agent/error` (before `turn/end`): `model.select(next)` + `agent.inbox.prepend('next-turn', recovery)` → inbox `next-turn` non-empty before `whenIdle()` resolves.
- Watcher: at `whenIdle()` it sees pending inbox → `'wait'` (never `'ready'`); `agent/inbox/inserted` fired during `prepend` (`manager.ts:1125`) already poked settlement, so `activation.poke !== observation` may return `'retry'` → loops. No settlement, no parent notification.
- Our `whenIdle().then(() => agent.wake())` starts the next turn; `agent/inbox/claimed` clears `omitClosingText` and pokes (`manager.ts:1126-1131`); the watcher loops and awaits the new turn. (The same `whenIdle().then(wake)` is needed even when no recovery message is queued, to release any input that arrived while the failing turn ran: `kick()` does not replay a non-abort wake.)
- On success, the fallback turn completes; `wait` until inbox empty; then `ready` → `captureLocalResult` uses the latest accounting turn (`completed`) → normal settlement message with the final assistant output; parent sees one `subagent-settled` (completed) message. The failed attempt is visible in the child log as `assistant/attempt`/`turn/end error`.
- If the chain is exhausted: do **not** enqueue; let the failed turn settle naturally → parent gets `Background subagent <name> failed before it finished.` + `Subagent failure (code: QUOTA…)`; `subagent/end.stopReason === 'error'`. For the Lead: no recovery message; the turn ends error and UI shows the failure; mark the request exhausted and stop.

Additional settlement details:
- `activation.failureAt` is only used to keep an *uncommitted* live failure; if the failed turn's `turn/end` could not be written, the watcher would see `failureAt` set and **wait** (it won't settle until another turn/end >= failureAt). Edge case; not our concern.
- `notifySettlement` returns early if the parent is not live / not owned by the same root (`manager.ts:1346-1368`). If the Lead finished its turn and went idle, the settlement notice is queued as `followup` and wakes it (`sendWaking` `:885-897`). For a Lead that is still running, it is delivered as `steer` (next step).
- Cap: `ActivationPool` default `maxActiveSubagents = 8` (`dsh-subagent\src\index.ts:163-175`, config in `dsh-base`), reserved at materialize; a resident child kept alive during fallback continues to hold its slot until it settles.
- `subagent/end` is emitted **after** `notifySettlement` (`finishDisposal` `:1330-1339`), so `subagent/end` listeners are too late to prevent the parent from being notified; use it only for metrics / post-hoc mapping cleanup.

**Auto-continue without premature dispatch: yes**, with the `agent/error`-time `model.select` + `inbox.prepend('next-turn', recovery)` + `whenIdle().then(wake)` pattern above. Risk if you deviate (e.g. `setTimeout`, waiting for `agent/status idle`, or appending inside `session/event`): the watcher may close the activation first, or the recovery silently never happens.

### 3.7 Clean failure when all routes are exhausted

- Member: as above, let the failed turn settle: parent receives `subagent-settled` notice with `stopReason:'error'` and the diagnostic `Subagent failure (code: CODE; HTTP status: N)`, `subagent/end.stopReason:'error'`. The Lead is not left waiting (it gets a notice), and the member is disposed/released.
- Lead: `turn/end` error surfaces as "本轮运行失败" in the UI; do not wake again. Ensure your state marks the request exhausted so a later `agent/status idle` or `turn/end` doesn't loop. `turn/end` has `reason.error.code` for the user/UI.

---

## 4. Auto-enabling native Team mode

- Service: `ctx.agentTeams` (`TeamService`, `dsh-agent-team\src\index.ts:26-30, 49-167`). Config `{ maxTasks: 256, defaultEnabled: false }` (`:52-55`); the base composition mounts `agent-team` (maxTasks 256) and `tool-agent-team` for every profile (`dsh-base\cordis.patch.yml:408-414`).
- API: `await ctx.agentTeams.setEnabled(rootAgent, true, signal?)` (`:113-120`):
  - Requires the **exact live root**: `const root = ctx.subagents.rootOf(agent); if (root !== agent) throw TEAM_LEAD_REQUIRED`. Calling it with a member throws.
  - Appends `team/mode {enabled}` if changed, then `await ctx.sessions.flush(root.session)`. Takes effect before persistence resolves.
  - `@Remote`; local host plugins call it directly (no principal check). Remote callers need target-session permission — not our path.
- What "Team mode" changes for a root and its whole tree: `tool-agent-team` listens to `team/mode` (global `session/event`), `agent/created`, `subagent/start`, `agent/disposed` and syncs per-Agent visibility: when `ctx.agentTeams.isEnabled(agent)` is true, the four board tools `team_task_create/list/get/update` are visible and the `team:policy` prompt section is shown; when false they are hidden (`dsh-tool-agent-team\src\index.ts:109-135, 259-261`). `isEnabled` resolves the caller's **root** and reads its `team/mode` projection (`dsh-agent-team\src\index.ts:96-99`), so enabling on the Lead covers all members; nothing else is needed per member.
- `defaultEnabled` is the built-in auto-enable path: `TeamService` listens `agent/created` and, for `source === 'startup'`, non-subagent sessions with no saved mode, calls `setEnabled(agent, true, signal)` (`dsh-agent-team\src\index.ts:83-88`). Resumes keep the saved mode (`projection.stateOf(...).enabled`).
- Members are **not** enabled individually; they are ordinary native subagents (`subagent` / `subagent_fork`) and the Lead coordinates them with the board. The messaging tools `send_message`, `list_agents`, `interrupt_agent` come from `dsh-tool-subagent-control` and are unchanged by Team mode (`dsh-tool-agent-team\README.md:55`). Note: tool policy says task readiness never starts an idle agent; `send_message` does (`tool-agent-team\src\index.ts:32-34`).
- Recommended plugin hook (for a session bound to your orchestrator preset):
  ```ts
  ctx.on('agent/created', async ({ agent, source, signal }) => {
    if (source !== 'startup' || agent.session.header.origin === 'subagent') return
    const team = ctx.get('agentTeams'); if (!team) return
    try { await team.setEnabled(agent, true, signal) } catch (e) { ctx.logger.warn(...) }
  })
  ```
  `agent/created` is **serial and awaited** before AgentLoop drives queued work (`dsh-agent\src\runtime-types.ts:321-334`, `index.ts:515-537`; `dsh-subagent` relies on the same ordering). `setEnabled` flushes persistence; if the session is resumed and already enabled it is a no-op append. Alternative: set `defaultEnabled: true` on the `agent-team` entry in the profile patch for all new roots (global; less targeted). Do not call `setEnabled` from `subagent/start` or on a child — it throws `TEAM_LEAD_REQUIRED`.
- "How the Lead enables members": in Team mode the Lead creates them with `subagent` (fresh) or `subagent_fork` (inherits completed steps) and names them (`name` arg, e.g. `reviewer`); `list_agents` shows names/paths; owner fields use the same names; `send_message` addresses names. Enabling is a root-only operation; members don't need separate enablement.

---

## 5. Mapping children → preset nodes, Lead detection, request boundaries, final answer

### 5.1 Lead vs member identification

- Member/new child: `session.header.origin === 'subagent'` (`child-agent.ts:118`), `parentSession` set, `delegationDepth` ≥ 1. `dsh-session\src\types.ts:117-134`: `origin` is `'subagent' | 'side' | 'rewind'`; do not infer from title/other fields.
- Root/Lead: at `agent/created`/`subagent/start` the authoritative check is `ctx.subagents.rootOf(agent) === agent` (`manager.ts:563-576`) — note it requires the exact live agent and the subagent runtime's residency; it throws `UNAUTHORIZED` for an independently resumed member with no active root. For a member, `ctx.subagents.rootOf(child)` gives the Lead Agent (also usable as the tree key).
- `ctx.subagents.namesOf(agent)` → `{ self, parent? }`: `self === 'lead'` and no `parent` for the root; members get their path (e.g. `reviewer`, `reviewer/checker`) or session id when unnamed (`manager.ts:601-611`, `ROOT_AGENT_NAME` in `names.ts`).
- At `agent/created` for a **root**, `rootOf(agent)` may be valid (residency is not required for roots: `rootOf` returns the caller when not delegated/not resident). At `subagent/start` for a child it is resident, so `rootOf`/`namesOf` work.

### 5.2 Mapping child → preset node

Recommended order:
1. On `subagent/start` (`info.local`), `const child = ctx.agents.get(info.id)`; `const name = ctx.subagents.namesOf(child).self`.
2. Node key candidates: full path (`reviewer/checker`), last segment (`checker`), and for cold resumes/fork names use the same rule. Look up in the preset bound to the tree root (`root = ctx.subagents.rootOf(child)` → `root.id` → preset binding; or the Lead's session id from `ctx.agents.get(info.parentSessionId)` → walk `rootOf`).
3. If the node has a chain: assign `chain[0]`. If no node or no chain: inherit Lead policy (see §2.5).
4. Record the assignment in your state keyed by `child.id` (and `runId` for the residency epoch) so failover can advance that member's chain and so a cold-resume `subagent/start` for the same durable child re-attaches to the node (the node is derivable from `namesOf` again). `subagent/end` → clean up the epoch (keep node binding if you want cold-resume continuity; note durable child id survives).
5. For a **cold-resumed** child, `materialize` runs again → `subagent/start` fires again (with the child's old selection from its log). Treat that as a fresh request epoch for the member: select the node's primary (or the appropriate route) before delivery; this also implements "new user request resets to primary" for the common case of the Lead sending a new task to an idle member.

Limitation: names are the only stable role signal at spawn time. The Lead can pick any name; your preset should define node ids/aliases matching the names your prompt tells the Lead to use (e.g. `researcher`, `reviewer`, `implementer`), with a default node for unmapped names. `label`/description is available only in the tool args (`tool/call`), not in the runtime activation info; not needed if name mapping is used.

### 5.3 New user-request boundary (sticky reset)

Reliable detection **must happen before `preStep` captures `model.current()`**. That read happens synchronously right after `inbox.claim()` inside `preStep` (`agent.ts:295-296`), in the same call stack as the `turn/start` append (`agent.ts:327-340`); the code between `turn/start` and `model.current()` is only `throwIfAborted`, step number, and `claim()` (no `await`). Consequences:

1. **A `turn/start` `session/event` listener cannot do the reset by appending**: appends are rejected while any append is being published (§3.5), and even a `queueMicrotask` scheduled there runs **after** `model.current()` has already been read (too late for this turn).
2. **`user/message` events are also too late**: the first `user/message` of a turn is appended in `step()` after `prepareRequest` started (`agent.ts:437-466`), i.e. after the selection was captured (`:296`). Use `user/message` for logging only.
3. **The correct place is the `agent/inbox/claimed` emit event** (`runtime-types.ts:384-394`): `inbox.claim()` calls `mutate(...)` (which appends `agent/inbox/spliced` and closes that append) and then emits `agent/inbox/claimed` for each claimed message **before** `claim()` returns to `preStep` (`inbox.ts:201-207`). Appending a `model/selection` from this listener is legal and lands before `preStep` reads `model.current()`. It fires for every claim — including the opening claim of every turn, whether the driver started from idle or looped to a new turn after a previous one (where no `agent/status` transition occurs).

How to tell the turn-opening claim from a mid-turn steering claim:
- Track turn/step with `session/event` (read-only flags, no appends): on `turn/start` set `{ openTurn: data.turn, stepStarted: false }`; on `step/start` set `stepStarted = true`; on `turn/end` clear `openTurn`. (`turn/start` is appended before any claim; `step/start` is appended after preStep returns, so during the opening claim `stepStarted === false`.)
- In `agent/inbox/claimed` `{ agent, message, turn }`: if `turn === st.openTurn && !st.stepStarted` → this message is part of the turn's opening batch. The opening batch is `[...all nextStep messages, nextTurn[0]]` (`claim` at `inbox.ts:201-207`); messages are emitted in that order.
- Qualifying "new request" sources: `user` (human prompt, `MessageSourceMap.user = {kind:'user'}`, `dsh-llm\src\message.ts:136`) and, for members and peer tasking, `agent-message` (`{kind:'agent-message', form:'relay', senderSessionId}`, `continuation-messages.ts:14-20, 48-76`).
- Non-qualifying: `subagent-settled` (`continuation-messages.ts:29-39`), `runtime-context`, `model-selection` (switch notice), `session-auto-resume`, goal continuation, and **your own** recovery source kind. These can start turns (a child's completion notice wakes the Lead) but do **not** begin a new user request — keep the sticky fallback position.
- Rule sketch:
  ```ts
  ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    const st = state.get(agent.id); if (!st) return
    if (st.openTurn !== turn || st.stepStarted) return          // mid-turn steer → same request
    if (isNewRequestSource(message.source.kind, st.role)) {     // Lead: 'user'; member: 'user'|'agent-message'
      const primary = st.chain[0]
      st.position = 0; st.exhausted = false; st.recovering = false; st.pendingRecovery = undefined
      if (!sameRoute(agent.model.current(), primary)) agent.model.select(primary)
    }
  })
  ```
  (`agent.model.current()` read is fine; `agent.model.select` appends `model/selection`; the append boundary is closed here.)
- Caveats:
  - A claim event for a non-qualifying message emits first (e.g. a `subagent-settled` notice in `nextStep` before the human opener), then the qualifying one; resetting on the latter is fine.
  - If a turn starts with a settlement notice while a human follow-up is queued behind it in `nextTurn`, the opening batch is the notice alone (`nextTurn[0]` = notice) → no reset; the Lead continues the same user request on its sticky route. The human message then opens the following turn and resets. That is the desired behaviour.
  - A queued human prompt arriving while the agent is **running** a fallback turn stays in `nextTurn`; the current turn's later steps claim only `nextStep` (`stepStarted === true`) → ignored; when the driver loops to the new turn, its opening claim fires with the human message → reset before `model.current()`. Correct.
  - `agent/status` `'running'` is **not** sufficient: it only fires when a driver starts from idle; turns opened by the in-driver loop (`agent.ts:420-425`) produce no status transition.
  - Appending `model/selection` during the opening claim happens after `turn/start`; if the turn then produces no request (e.g. empty input path at `agent.ts:345-351`), the selection still stands for the next turn — same as any pre-selected model.
  - Members created by `subagent/start` already had their primary selected before their first claim; the first task (`agent-message`) claim will "reset" to primary again (no-op) and initialise `openTurn` state if needed.

Lead-specific: a human prompt `source.kind === 'user'` resets the Lead's chain. For a Lead, `agent-message` can also arrive from a teammate via `send_message` (delivered as a steer or a queued prompt); decide whether that is a "user request" for the Lead (recommended: only `user` resets the Lead; `agent-message` resets members, where it is the task/steering input). Document the choice in the preset docs.

### 5.4 Completed final answer

- Per-turn: `turn/end` with `reason.kind === 'completed'` (`types.ts:202-234`). `blocked`, `max-tokens`, `aborted`, `error` are not completed answers.
- Whole request finished for an Agent: a `turn/end` completed (not `max-tokens`), inbox empty, and `agent.status === 'idle'` (`agent/status` emit with `'idle'`, or `await agent.whenIdle()`). The loop only stops when no pending input and no live tool call/turn continuation remain (`agent.ts:383-389, 420-425`); `turn-stopping` serial listeners can still steer, so a "completed" `turn/end` may be followed by another turn within the same request if someone steers at that hook (`runtime-types.ts:470-487`). Therefore do **not** treat a single completed `turn/end` as "request over" for cleanup/sticky-reset; treat request-over as "completed turn + no pending inbox + idle", or simply rely on the next qualifying `agent/inbox/claimed` opening claim to reset (§5.3).
- For members: the authoritative "member finished / failed" signals are `subagent/end` (`stopReason`, `lastAssistantMessage`) and the `subagent-settled` notice delivered to the parent. With fallback recovery active, the member does not emit `subagent/end` until a turn ends without a queued recovery message.
- `turn/end` completed with pending inbox means the driver immediately opens another turn (`agent.ts:420-425`); sticky state must be preserved across those.

### 5.5 Persisting sticky state

- In-memory `Map<SessionId, RoutingState>` is enough for "sticky for one user request" (process lifetime). It is not persisted across plugin reload/restart: on first observation of an existing session, treat the state as fresh (the next qualifying opening claim resets to primary; a member's cold-resume `subagent/start` resets to node primary). This matches "next user request resets to primary".
- Do not write a new session event type unless you need durability; `model/selection` already persists the chosen model, and `turn/end`/`agent/inbox/spliced` events allow reconstructing which request a selection belongs to if a restart-resilient state is ever needed.

---

## 6. Tests / fake adapters available locally

What is shipped vs not:
- **No testkit packages are installed in the Desktop runtime.** `dsh-agent-loop`'s manifest lists devDependencies `@deepseek-ai/dsh-agent-loop-testkit`, `@deepseek-ai/dsh-tool-testkit`, `@deepseek-ai/dsh-client-test-runtime` (and `dsh-subagent`, `dsh-tool-subagent`, `dsh-session-auto-resume` do too), but `fs.existsSync(.../node_modules/@deepseek-ai/dsh-agent-loop-testkit)` is **false** and they are absent from `dsh-desktop-runtime`'s dependencies. The upgrade guide `dsh\docs\upgrade-guide\v0.3.0-rc.2\agent-testing-register\guide.md` documents `registerTestAgent` from `@deepseek-ai/dsh-agent-loop-testkit` — usable only if those packages can be obtained from the DSH source checkout/npm; not available offline here.
- Nothing in the installed packages is a ready-made "fake LLM adapter". You would write one.

Concrete test strategies (in increasing fidelity):
1. **Pure unit tests (no DSH runtime)** — factor the routing decision logic into a pure module: `classifyFailure(code, status)`, `nextRoute(chain, position, {aborted, exhausted})`, `isNewRequest(messages)`. Test with `node:test`/`vitest`: every eligible/ineligible code, chain exhaustion, sticky reset on `user`/`agent-message`, no reset on `subagent-settled`/recovery/`model-selection`, abort paths. This covers most of the logic and needs no runtime.
2. **Fake `LlmAdapter` in an isolated DSH profile / headless harness** (best integration test without real quota failures):
   - `ctx.llm.registerAdapter(['fake-primary','fake-fallback'], adapter)` (`dsh-llm\src\index.ts:391`) with an `LlmAdapter` subclass implementing `prepareCall`/`stream` (and `providerRetryPolicy` to tune retries; default policy would retry RATE_LIMIT/SERVER 5×, so for fast tests return a policy `{mode:'normal', maxRetries:0}` or use `QUOTA` which is non-retryable).
   - `stream()` can simply throw `new LlmError('quota exhausted', 'QUOTA')`; `LlmRuntime.adapterStream` catches it and yields a terminal `{type:'finish', reason:{kind:'error', failure}}` (`index.ts:1135-1137, 1201-1210`), which ends in `turn/end` error with `code:'QUOTA'` — exactly the real path. Or yield normal chunks on the fallback route. Verify `prepareCall` contract by reading `LlmAdapter` in `dsh-llm\src\index.ts:198-300+`.
   - Run it in a throwaway `DSH_HOME`/profile (copy the base profile or use `dsh-sdk-minimal`/`headless` with `--patch`; never the desktop profile). Load agent-loop + session store/persistence + your plugin + fake adapter, create a root Agent with `ctx.agents.create({ agentOptions: { provider:'fake-primary', model:'m1' } })`, set a chain `[fake-primary/m1, fake-fallback/m2]`, send a user message (`agent.followup(createUserMessage({content:[...], source:{kind:'user'}}))`), then assert on the session log order: `turn/start` → failed `assistant/attempt` → `turn/end(error QUOTA)` → **`model/selection(fake-fallback)`** → **`agent/inbox/spliced` (recovery message)** (these two are appended by the `agent/error` listener, i.e. after `agent/error` and before `turn/end`; the durable log order is `turn/end` then `model/selection` then the inbox splice — verify actual seqs in the test) → `turn/start` (next turn) → `user/message(source team-orchestrator-fallback)` → `request/header(provider fake-fallback)` → `assistant/message(source fake-fallback)` → `turn/end(completed)`; exactly one recovery message; Lead path and member path. Also assert that appending inside a `session/event` listener throws (negative test of the reentrancy rule).
   - For the **member** path, mount `dsh-subagent` + `subagent-spawn-in-process` and create a Lead with a subagent tool (or call `ctx.subagents.startActivation({provider:'spawn', label, name, prompt, parent, delivery:'parent', signal})`), fail the fake-primary route for the child, and assert the parent gets exactly one `subagent-settled` **completed** notice (not an error notice), and that the child was not disposed between attempts. This directly tests the settlement race (§3.6) — the most important integration test.
   - Headless entry points exist: `dsh --profile headless "task"` (`dsh-headless` README) and `dsh --profile sdk-minimal` (`dsh-sdk-minimal` README); both accept profile/patch composition; using a disposable `DSH_HOME` keeps the desktop profile untouched.
3. **Local mock HTTP provider** (closer to production, no quota): run a small local server returning `402`/`429`/`503` with OpenAI/DeepSeek error JSON and point a `pi-ai`/DeepSeek provider's base URL at it (in the throwaway profile). `pi-ai` classifies 402-with-quota text as `QUOTA`, 429 as `RATE_LIMIT`, 5xx as `SERVER` (`dsh-llm-pi-ai\src\stream.ts:76-100`); DeepSeek transport maps 402→`QUOTA`, 429→`RATE_LIMIT`, 5xx→`SERVER` (`dsh-llm-deepseek\src\transport.ts:60-80`). This validates real adapter classification and retry policy, but needs provider config in the isolated profile and network stack to localhost.
4. **Cheap real-runtime smoke without quota**: chain `[bogus-provider/model, real-provider/model]` — `NO_ADAPTER` flows to `turn/end` error code `NO_ADAPTER` (via `adapterStream` → error chunk; see §3.1). Only if you include `NO_ADAPTER` in the eligible set; mark it test-only if you don't want config mistakes to fail over silently. (A bogus *model* on a real provider may produce `UNKNOWN_MODEL`/404; depends on provider.)

Live-probe status: none of the above was run in this research (read-only task). The code paths are source-verified; the end-to-end fallback flow and the member settlement behavior should be confirmed by the fake-adapter integration test before shipping.

---

## 7. Recommended design + code sketches

### 7.1 Architecture (minimal)

One new profile bundle plugin (`dsh-team-orchestrator`) with host-side code only (UI optional). It owns:

1. **Preset registry + per-session bindings** (where presets come from is a separate design; see `core-notes.md`). Each preset: `lead: { chain: Route[] }`, `nodes: Record<nodeId, { chain: Route[] }>`, optional `defaultNode`, and maybe `inheritLead` fallback chain. A session bound to a preset gets a `SessionRouting` state.
2. **Lead detection + Team enable**: on `agent/created` for root sessions bound to a preset, `await ctx.agentTeams.setEnabled(agent, true, signal)`.
3. **Member route assignment**: on `subagent/start`, map `namesOf(child).self` to node → select `chain[0]`; if no node/chain, inherit the Lead's policy; record state.
4. **Request boundary**: on `agent/inbox/claimed`, for the turn-opening claim (`openTurn === turn && !stepStarted`, tracked read-only from `session/event`), if the claimed message has a human/`agent-message` source, reset state to primary (`model.select(chain[0])`) — this lands before `preStep` reads `model.current()`.
5. **Failure/fallback**: on `agent/error` (emitted before `turn/end`, never for aborts) with an eligible failure code, if not exhausted: select next route, `inbox.prepend('next-turn', recoveryMessage)`, `whenIdle().then(wake)`; on completed/aborted/`agent/inbox/discarded` clean up. If exhausted: mark and stop (the turn/notice does the rest).
6. **Cleanup**: `agent/disposed` removes per-agent state (not the cold durable node binding unless desired); `subagent/end` cleans the activation epoch.

No timers/sleep/polling. No `subagent` tool replacement. No `llm/stream` wrapper. No `agent/request-finish` hook needed for fallback.

### 7.2 Event wiring

```ts
// host plugin entry
export const name = 'dsh-team-orchestrator'
export const inject = ['agents', 'sessions', 'llm']   // add only what you access via ctx.<svc>
// agentTeams/subagents are accessed opportunistically with ctx.get(...), so not required injects
// (AGENTS.md rule: declare every ctx.<service> you read directly; ctx.get('x') is the optional form.)

export function apply(ctx: Context) {
  const state = new RoutingRuntime(ctx)          // pure-ish state machine + Maps

  // 1. enable Team mode for bound roots (serial, awaited before first turn)
  ctx.on('agent/created', async ({ agent, source, signal }) => {
    if (source !== 'startup' || agent.session.header.origin === 'subagent') return
    const preset = state.presetForRoot(agent)
    if (!preset) return
    const team = ctx.get('agentTeams')
    if (!team) return
    try { await team.setEnabled(agent, true, signal) }
    catch (e) { ctx.logger.warn(`team-orchestrator: setEnabled failed: ${String(e)}`) }
  })

  // 2. assign a member's initial route before its first delivery
  ctx.on('subagent/start', (info) => {
    if (!info.local) return
    try { state.onSubagentStart(info) } catch (e) { ctx.logger.warn(...) }
    // synchronous: child = ctx.agents.get(info.id)
    // name = ctx.subagents.namesOf(child).self → node → chain[0]
    // child.model.select(chain[0])  (synchronous; wins before submitMaterialized)
  })

  // 3. read-only turn/step tracking for request-boundary detection — NO appends here!
  ctx.on('session/event', (session, event) => {
    try { state.observeSessionEvent(session, event) } catch (e) { ctx.logger.warn(...) }
    // turn/start → openTurn = turn, stepStarted = false
    // step/start → stepStarted = true
    // turn/end   → openTurn = undefined (and roll back pendingRecovery on 'aborted', see §7.3)
  }, { global: true })

  // 4. sticky reset at the turn's opening claim — appends are legal here and
  //    land before preStep reads model.current()
  ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    try { state.onInboxClaimed(agent, message, turn) } catch (e) { ctx.logger.warn(...) }
  })

  // 5. failover trigger — emitted before turn/end and never for aborted turns;
  //    appends are legal here and land before the driver goes idle
  ctx.on('agent/error', ({ agent, error }) => {
    try { state.onAgentError(agent, error) } catch (e) { ctx.logger.warn(...) }
  })

  ctx.on('agent/disposed', ({ agent }) => state.forget(agent.id))
  // optional: roll back a queued recovery message that cancellation discarded (appends are legal here)
  ctx.on('agent/inbox/discarded', ({ agent, message }) => state.onInboxDiscarded(agent, message))
  // optional: ctx.on('subagent/end', info => state.onSubagentEnd(info))
}
```

`ctx.on('session/event', …, { global: true })` follows the `tool-agent-team` precedent (`dsh-tool-agent-team\src\index.ts:128`): it bypasses scope filters so the host plugin sees every Agent's events. `subagent/start` / `agent/error` / `agent/inbox/claimed` are agent-scoped emits; host-level (unscoped) listeners receive all (`dsh-subagent\src\lifecycle.ts:39-62`, `dsh-agent\src\dispatch.ts`, `dsh-scope` only narrows scoped listeners). **Never append from the `session/event` listener** — `Session.append` rejects reentrant publication (§3.5); do all routing mutations in `agent/error`, `agent/inbox/claimed`, `subagent/start`, `agent/created`.

### 7.3 State machine sketch

```ts
type Route = { provider: string; model: string; reasoningEffort?: string }
type Chain = readonly Route[]              // ordered: [0] primary, [n] last fallback

interface SessionRouting {
  sessionId: SessionId
  role: 'lead' | 'member'
  nodeId?: string
  chain: Chain
  position: number                         // index currently in use (or last attempted)
  recovering: boolean                      // a fallback turn is pending/running
  exhausted: boolean                       // chain exhausted for this request
  pendingRecovery?: { messageId: MessageId; fromPosition: number; prevRoute: Route }
  target?: Agent                           // for members: child Agent; for lead: root
}
```

- `chain` for a member is fixed at `subagent/start` from its node; for a member with no chain, synthesized from the Lead's current state at spawn.
- `observeSessionEvent(session, event)` — **read-only, no appends** (called from `session/event`):
  - `turn/start`: ensure a state exists for `session.id` (first turn after load → create with preset lead chain or member chain, position 0); `st.openTurn = event.data.turn; st.stepStarted = false`.
  - `step/start`: `st.stepStarted = true`.
  - `turn/end`: `st.openTurn = undefined`. If `reason.kind === 'aborted'` and `st.pendingRecovery` exists, we cannot remove/select here (append forbidden); set a deferred flag `st.abortCleanup = true` and let a microtask (still before idle? not needed for correctness, it's only cleanup) or the next legal point (`agent/inbox/discarded` / next `agent/inbox/claimed`) do: `inbox.remove(msgId)` if still pending, `model.select(prevRoute)`, `position = fromPosition`, `recovering = false`, `pendingRecovery = undefined`. If the inbox was already cleared by `agent.cancel`, `inbox.remove` returns false; just roll back the state. If `reason.kind === 'error'`, the `agent/error` listener (which already ran *before* `turn/end`) did the scheduling; here only record `st.lastTurnEnd = { turn, kind: reason.kind, code }`. If `reason.kind === 'completed'` and `st.recovering` and the completed turn was our recovery turn → `st.recovering = false` (position stays; sticky until the next request). Reset position only on a new request.
- `onInboxClaimed(agent, message, turn)` — called from `agent/inbox/claimed` (appends legal, lands before `model.current()`):
  - `st = state.get(agent.id)`; if none return.
  - if `st.openTurn !== turn || st.stepStarted` → return (mid-turn steer / later step, same request).
  - if `isNewRequestSource(message.source.kind, st.role)` (Lead: `'user'`; member: `'user'` or `'agent-message'`, §5.3):
    `position = 0; recovering = false; exhausted = false; pendingRecovery = undefined; abortCleanup = false`; `primary = st.chain[0]`; if `!sameRoute(agent.model.current(), primary)` → `agent.model.select(primary)`.
  - if `message.source.kind === 'team-orchestrator-fallback'` → nothing (recovery turn; `recovering` already true, position advanced).
  - if the source is `subagent-settled` / other notice → nothing (sticky).
  - If `st.abortCleanup` is pending, perform the rollback above (append-safe here).
- `onAgentError(agent, error)` — called from `agent/error` (emitted before `turn/end`, never for aborts; appends legal):
  - `failure = failureOf(error)`; `st = state.get(agent.id)`; if `!st` return (no routing for unbound sessions) or lazily create if this is a bound session.
  - if `st.exhausted` → return.
  - if `!isFallbackEligible(failure.code, failure.status)` → return. (Tool failures, `UNKNOWN`, `AUTH`, `INVALID_REQUEST`, `CONTEXT_WINDOW_EXCEEDED`, etc. are not eligible.)
  - if `st.position + 1 >= st.chain.length` → `st.exhausted = true; st.recovering = false; return` (clean failure: member settles as error; Lead turn ends error; no resume).
  - else `next = st.chain[st.position + 1]`; `prev = st.chain[st.position]` (or `currentSelection(agent, st)`); `st.position += 1; st.recovering = true; st.lastTurnEnd = undefined`
    - `agent.model.select(next)` (synchronous; legal here; read at next step prep)
    - `const msg = createUserMessage({ content:[{type:'text', text: recoveryText(failure.code, next)}], source:{kind:'team-orchestrator-fallback'} })`
    - `agent.inbox.prepend('next-turn', msg)` (append legal; prepends ahead of any queued follow-up; does not wake the running driver)
    - `st.pendingRecovery = { messageId: msg.id, fromPosition: st.position - 1, prevRoute: prev }`
    - `void agent.whenIdle().then(() => { const s = state.get(agent.id); if (s && ctx.agents.get(agent.id) === agent && s.pendingRecovery?.messageId === msg.id) agent.wake() }).catch(() => {})`
- Cleanup edge cases:
  - If an abort arrives after scheduling: the failed turn's `turn/end` was `error` (we scheduled in `agent/error`); before the recovery turn starts, a user cancel calls `agent.cancel` → `inbox.clear()` (unless `keepInbox`) which removes our recovery message and emits `agent/inbox/discarded` (`runtime-types.ts:395-402`). Our `whenIdle` wake then sees no pending → no-op. Handle the `agent/inbox/discarded` event (append legal: emitted after the splice append): if it is our `pendingRecovery.messageId`, roll back `position = fromPosition; recovering = false; pendingRecovery = undefined` and `agent.model.select(prevRoute)` (so a subsequent non-new-request turn, e.g. a settlement notice for the Lead, does not run on the un-run fallback route). If `keepInbox` was used, the message survives and runs as a recovery turn; on that turn's `agent/inbox/claimed` you'll see the fallback source — if an abort was observed in between (`abortCleanup`), you may prefer to skip; simplest is to document that a cancelled-with-keepInbox recovery turn still runs, or remove it in `discarded`/abort cleanup only when it is still pending.
  - If the recovery turn itself fails (`agent/error` again): state has `position` at the failed route, `recovering=true`; schedule the next route as above. If exhausted → clean failure.
  - `turn/end` `error` whose `code` is not eligible (e.g. tool failure): do nothing. `recovering` may remain true from an earlier scheduling? Only if the recovery turn failed with a non-eligible code: set `recovering=false` on any `turn/end` that is not our scheduled failure — simplest: in `observeSessionEvent` `turn/end`, if `reason.kind !== 'error'` or `!isFallbackEligible(reason.error.code, reason.error.status)` then `st.recovering = false` (and clear `pendingRecovery` if the message was consumed).
- `recoveryText`: short, model-facing, not a new task: e.g. `[orchestrator] The previous model request failed (code QUOTA; HTTP status n/a) before completing this task. The orchestrator switched this session to <provider>/<model>. Continue the same task from where it left off using the context above; do not repeat work that already completed.` Do not add tool calls or secrets. Same text for Lead and members.

### 7.4 `subagent/start` handler sketch

```ts
onSubagentStart(info) {
  const child = this.ctx.agents.get(info.id)
  if (!child) return
  const root = this.ctx.subagents.rootOf(child)     // Lead Agent
  const preset = this.presetForRoot(root)
  const names = this.ctx.subagents.namesOf(child)   // { self, parent }
  const name = names.self
  const nodeId = preset?.resolveNode(name)          // e.g. 'reviewer/checker' → 'checker' → default
  const leadState = this.state.get(root.id)         // may be undefined if Lead hasn't run a turn yet
  const chain: Chain =
    (nodeId && preset.nodes[nodeId]?.chain?.length ? preset.nodes[nodeId].chain : undefined)
    ?? (leadState
         ? [this.currentSelection(root) ?? leadState.chain[leadState.position], ...leadState.chain.slice(leadState.position + 1)]
         : (preset?.lead.chain?.length ? preset.lead.chain : [this.currentSelection(child) ?? fail]))
  const st: SessionRouting = { sessionId: child.id, role: 'member', nodeId, chain, position: 0, recovering: false, exhausted: false, target: child }
  this.state.set(child.id, st)
  const primary = chain[0]
  // synchronous; new pending selection wins over the 'model/selection' that setup appended
  if (!sameRoute(child.model.current(), primary)) child.model.select(primary)
}
```

For an unmapped node with no Lead chain yet, fall back to the selection the child already has (inherited from parent) plus the configured default fallback chain — do not throw inside the event listener.

### 7.5 Team enable (optional targeted variant)

If presets are selected per session only after creation (e.g. a `/team-use` command after the session exists), the `agent/created` handler above won't see a binding yet; also enable when the binding is applied: keep a per-root `enabled` flag and call `setEnabled(rootAgent, true)` from the binding code (root-only), plus on `agent/created` for already-bound/reloaded sessions. If you want a global default instead, set `config.defaultEnabled: true` on the `agent-team` row in the profile patch — the built-in listener does the rest.

### 7.6 `llm/stream` — only if you ignore the recommendation

Sketch (for completeness, **not** recommended): 

```ts
ctx.on('llm/stream', (options, next) => {
  async function* run() {
    let sawError = false
    for await (const chunk of next()) {
      if (chunk.type === 'finish' && chunk.reason.kind === 'error' && eligible(chunk.reason.failure)) {
        sawError = true
        break
      }
      yield chunk
    }
    if (sawError && !options.__fallback) {
      yield* ctx.llm.stream({ ...options, provider: fb.provider, model: fb.model, __fallback: true } as any)
    }
  }
  return run()
})
```

Problems as listed in §3.4 (attribution, replay state, selection mismatch, prompt/context mismatch, retries). If fallback is attempted this way, the loop records the primary model as the author of fallback content; that is a correctness bug, not just cosmetics.

---

## 8. Limitations, risks, and open questions

1. **`model.select` validation** — `agent.model.select` trusts the caller. If a chain route is invalid (unknown provider/model/effort), the first request fails; with `agent/error` fallback the next route is tried (if the error code is eligible), but a bad chain can consume turns. Pre-validate chains with `llm.resolveCallConfig` at preset save/load; for cold `selectModel` use `ctx.subagents.selectModel` (validated) when not racing delivery.
2. **Failures that never end a turn** — if the provider's `retryPolicy.mode === 'always'`, `llm-retry` retries forever and `agent/error`/`turn/end` never fire; no fallback (nor any final failure). Check provider policy / ensure normal mode for routed providers. `rate limit` with a `providerRetryAfterMs` greater than `maxDelayMs` in normal mode skips retries and ends the turn immediately (fallback triggers), which is fine.
3. **Failure code coverage** — classification is code-based. Provider-specific "overloaded" wordings map to `SERVER` for DeepSeek/pi-ai; some providers may surface `PI_AI_ERROR`, `HTTP_<status>`, or custom strings. Unknown codes fall through; include an allowlist, not a denylist. `UNKNOWN` is used for any non-`LlmError` error (including tool failures) — never fall back on it. `CONTEXT_WINDOW_EXCEEDED` must be excluded (the requirement says so, and it needs compaction, not a model switch).
4. **Tool failures vs model failures** — a turn can fail because a tool threw (`ToolBatchExecutionError` → `throw error.cause` at `agent.ts:602-608`); `turn/end` code is `UNKNOWN` or the tool's code. Not eligible. A worker that dies from a tool crash is not routed around.
5. **Mid-turn vs per-request** — fallback always starts a **new turn**, not a new step inside the same turn. Any turn-scoped semantics (e.g. max-tokens state, turn-stopping hooks) restart. If the failed turn had tool calls pending, `ToolCallRecovery` writes recovery `tool/result`s before `turn/end` (`agent.ts:367-380`); they stay in history and the fallback turn sees them. Verify tool-call loops behave acceptably in the integration test.
6. **Settlement race for members** — only enqueueing the recovery message **before the driver goes idle** keeps the activation alive: synchronously in the `agent/error` listener (recommended) or in a microtask queued during the `turn/end` append. Any async delay (awaiting an HTTP settings read, `setTimeout`, `setImmediate`) lets `watchLocalSettlement` see an empty inbox after `whenIdle()` and close the child, delivering a failure `subagent-settled` notice to the parent first (`manager.ts:1194-1261, 1330-1368`). Also never append from a `session/event` listener: the append is rejected and the event bus swallows listener errors, so the recovery silently doesn't happen (`dsh-session-store\src\index.ts:461-473`).
7. **Parent dispatch timing** — with the fix, the parent is not notified until the member finally settles. But if a fallback chain is exhausted, the parent receives the failure notice and may dispatch compensating work; that is expected "clean failure". If the Lead was running when the notice arrives, it is delivered as a **steer** (next step); if idle, a new turn starts (`sendWaking`, `manager.ts:885-897`).
8. **`model.select` while the target is running** — selection is only read at the next step preparation. Selecting during a running turn does not affect that turn's remaining steps; our pattern selects in `agent/error` (after the failed turn's last step, before the next turn). If a user sends a new prompt while our recovery is queued, the recovery message was `prepend`ed ahead of it, so the recovery turn starts first; the human message opens the following turn and resets to primary. If the human message was already queued before the failure, `prepend` still puts recovery first (or, per policy, skip recovery and just wake so the new request runs immediately on primary — see §3.5). The pending-wake issue (queued input parked after a failed turn because `kick` only replays `wakeRequested`) is handled by the `whenIdle().then(wake)` step.
9. **Deep descendant members / nested trees** — `namesOf` returns full paths; `rootOf` maps to the Lead. A member spawning its own children triggers `subagent/start` for them too; map by full path/leaf against the same preset or inherit from direct parent's policy. The Lead enables Team for the whole tree through root mode; board tools appear for descendants too.
10. **Cold resume / restart** — state is in memory; after a plugin reload/restart, the first opening claim of a human/`agent-message` turn resets the Lead/member to primary (the `agent/inbox/claimed` handler lazily creates state with the preset chain); a member's cold-resume `subagent/start` re-assigns node primary before delivery. An in-flight recovery message from before the restart is a durable `user/message` with our source kind and will run as a normal turn (stickiness state lost; chain position resets on the next qualifying request). If you need exact resume semantics, reconstruct from the log (`model/selection`, `turn/end`, `user/message` sources).
11. **`subagent_fork` and route changes** — changing a fork child's model breaks provider-side prefix reuse; the preset may give fork children the parent route or accept the cost. `subagent_fork` exposes no model args; our `subagent/start` select works regardless.
12. **Error notice text leaks codes only** — the member failure notice includes `code` and HTTP `status` but not the raw message (`activation.ts:190-197`); no secret leakage. Our own recovery text should not include error bodies either.
13. **Plugin load order** — the design does not depend on waterfall listener order. `subagent/start`, `agent/error`, `agent/inbox/claimed`, `session/event` are emit listeners; order relative to `tool-agent-team` sync etc. is irrelevant as long as we do not append inside `session/event`. `agent/created` setEnabled must run before AgentLoop drives input; it does (serial dispatch), but if another `agent/created` listener throws first, creation fails regardless.
18. **Append reentrancy (hard constraint)** — `Session.append` rejects reentrant publication (`dsh-session-store\src\index.ts:461-473`); `session/event` listeners must only observe. All routing mutations happen in `agent/inbox/claimed` (reset), `agent/error` (fallback), `subagent/start` (member route), `agent/created` (team mode), or (for cleanup) `agent/inbox/discarded`. Each of these is emitted after the relevant append completed / outside an append boundary. If you ever move logic into `session/event`, defer it with `queueMicrotask` and check ordering (never `setTimeout` for members).
19. **Recovery turn ordering vs queued input** — `agent.inbox.prepend('next-turn', msg)` ensures the recovery runs before user/peer messages queued behind a failed turn; `followup` would put it after them and can produce a spurious extra recovery turn after the new request. Alternatively skip recovery when a new qualifying request is already pending and just wake the driver. Decide and test both.
14. **`ctx` service injection** — per this workspace's AGENTS.md: any `ctx.<service>` read must be in top-level `inject`; use `ctx.get('agentTeams')`, `ctx.get('subagents')` for optional services. `subagent/start` payload doesn't include an Agent, so `ctx.agents.get(info.id)` requires `agents` in inject; `sessions`/`llm` as used.
15. **Scope-filtered listeners** — `session/event` is scope-filtered; register with `{ global: true }` (precedent `dsh-tool-agent-team/src/index.ts:128`). `subagent/start`/`agent/created` at host level receive all agents; do not register inside an agent-scoped ctx.
16. **Not live-verified** — all of the above is from reading 0.4.0-rc.1 sources. Before shipping, run the fake-adapter integration tests (§6) especially: (a) `agent/error` order vs `turn/end`/`whenIdle()` and retry→error ordering for `RATE_LIMIT` (default 5 retries) and `QUOTA` (immediate), (b) member settlement with recovery queued in `agent/error`, (c) cold-resume `subagent/start` re-assignment, (d) `installModelSelection` notice + `request/header` showing the fallback route, (e) `agent/inbox/claimed` fires before `model.current()` for both a driver-start turn and an in-loop second turn (queued human prompt), (f) append inside `session/event` really is rejected (negative test) and not accidentally relied upon.
17. **`turn/end` error with code `UNKNOWN` for LLM failures?** `LlmError.failure` always carries the adapter's code; `UNKNOWN` only for non-`LlmError` throws. Providers that throw plain Errors get normalized at `adapterFailureChunk` (`adapter-failure.ts`), so real LLM failures carry real codes. If a custom middleware throws a plain Error from `llm/stream`, it ends as `UNKNOWN` and will not fail over — acceptable; document it.

---

## 9. Source index (primary files read)

- Agent model API: `dsh-agent\src\model-selection.ts`, `dsh-agent\src\runtime-types.ts:57-75, 158-184, 318-500`, `dsh-agent\src\index.ts:268-291, 515-537`.
- Loop: `dsh-agent-loop\src\agent.ts:168-192, 237-316, 320-426, 428-613, 616-657, 660-748`; `dsh-agent-loop\src\inbox.ts:148-207`.
- LLM: `dsh-llm\src\index.ts:66-79, 198-230, 963-1027, 1029-1044, 1071-1198, 1201-1210`; `dsh-llm\src\error.ts:17-74, 158-164`; `dsh-llm\src\retry-policy.ts:15-26, 91-99, 156-167`; `dsh-llm\src\message.ts:135-140`; `dsh-llm\src\adapter-failure.ts`.
- Retry: `dsh-llm-retry\src\index.ts:121-136, 185-189, 191-248`.
- Provider classification: `dsh-llm-deepseek\src\transport.ts:60-80`; `dsh-llm-pi-ai\src\stream.ts:49-100`; `dsh-llm-deepseek-account\src\index.ts:58-59`.
- Subagents: `dsh-subagent\src\index.ts:108-145, 249-272, 385-405, 536-551, 573-601`; `dsh-subagent\src\types.ts:55-131, 150-195`; `dsh-subagent\src\manager.ts:352-475, 563-611, 683-750, 765-845, 857-897, 1024-1172, 1194-1368, 1383-1425, 1449-1566`; `dsh-subagent\src\activation.ts:144-214`; `dsh-subagent\src\child-agent.ts:75-91, 105-122`; `dsh-subagent\src\model-selection.ts`; `dsh-subagent\src\lifecycle.ts:80-106`; `dsh-subagent\src\continuation-messages.ts:13-174`.
- Subagent tools: `dsh-tool-subagent\src\index.ts:47-105, 144-352`; `dsh-tool-subagent\src\model-selection.ts:126-175`; `dsh-tool-subagent\src\model-selection-settings.ts:32-71`; `dsh-tool-subagent-control\src\index.ts`.
- Tools pipeline: `dsh-tools\src\events.ts:6-66`; `dsh-tools\src\pipeline.ts:182-259, 296-348, 373-446, 599-641`; `dsh-tools\src\contracts.ts:56-70`.
- Team: `dsh-agent-team\src\index.ts:48-165`; `dsh-agent-team\src\types.ts:98-109`; `dsh-tool-agent-team\src\index.ts:27-35, 101-135, 259-261`.
- Session/events: `dsh-session\src\index.ts:34-84`; `dsh-session\src\types.ts:117-168, 189-234, 283-429`; `dsh-session-store\src\index.ts:370-380, 388-426, 461-473` (append reentrancy guard).
- Auto-resume pattern: `dsh-session-auto-resume\src\index.ts:42-47, 218-238, 283-308`.
- Cordis: `cordis\src\events.ts:121-127, 184-216, 242-256, 299-316, 351-360`.
- Presets/composition: `dsh-web-app\presets\standard.patch.yml:88-104`, `dsh-web-app\presets\cordis.patch.yml:84-100`, `dsh-base\cordis.patch.yml:111-112, 405-447, 573-574`.
- Testing: `dsh-agent-loop\package.json` devDependencies; `dsh\docs\upgrade-guide\v0.3.0-rc.2\agent-testing-register\guide.md`; `dsh-headless\README.md`; `dsh-sdk-minimal\README.md`; absence of `dsh-agent-loop-testkit` / `dsh-tool-testkit` / `dsh-client-test-runtime` under installed `node_modules/@deepseek-ai`.
