# DSH 0.4.0-rc.1 host-API notes — `dsh-team-orchestrator`

**Scope:** host APIs needed for `/team-new`, `/team-use`, one tiny model-facing tool, hidden per-session prompt, resume-safe state, and an auxiliary-LLM prompt editor.
**Installation verified:** `%USERPROFILE%\AppData\Local\Programs\DeepSeek Harness\resources\app.asar\dsh` — `@deepseek-ai/dsh-desktop-runtime` **0.4.0-rc.1** (`dsh/package.json:1-13`), Desktop profile `desktop`, `DSH_HOME=%USERPROFILE%\.dsh`.
**Runtime verification (2026-12-28):** `cordis_inspect` Host `Service` catalog shows live services `commands`, `tools`, `systemPrompt`, `agents`, `auxiliaryModel`, `llm`, `skills`, `storage`, `storageDomain`, `sessionProjections`, `agentTeams`. `ctx.auxiliaryModel` and the skill stack are mounted in this profile. `dsh-home-paths` is a **library**, not a `ctx` service. `dsh-llm` exposes both `ctx.llm.stream(options)` and `ctx.llm.prepareCall(...)`.

All paths below are relative to `...\app.asar\dsh\node_modules\@deepseek-ai\`; `lib/` mirrors `src/`.

---

## 1. Slash commands

### Registration shape (exact)

`ctx.commands.register(definition)` — `@deepseek-ai/dsh-commands` (`src/index.ts`, README 30-70; `CommandDefinition` from live Inspect):

```ts
interface CommandDefinition {
  readonly definitionId?: CommandDefinitionId   // branded, optional stable id
  readonly name: string                         // lowercase; letters digits _ -
  readonly description: string
  readonly input?: { hint: string; attachments?: boolean }
  readonly recordInput?: boolean                // default true
  readonly handler: (invocation: CommandInvocation) => CommandResult | Promise<CommandResult>
}
interface CommandInvocation {
  readonly commandId: CommandId
  readonly agent: Agent                         // exact receiving agent
  readonly rawInput: string                     // everything after the name, including separator whitespace
  readonly attachments: readonly (ImageBlock | FileBlock)[]
  readonly signal: AbortSignal
}
type CommandResult =
  | { kind: 'success'; text?: string; sourceEventSeq?: SessionSeq }
  | { kind: 'error'; text: string }
```

`register()` returns the exact effect disposer; duplicate names in one layer throw. Wrap registration in the plugin's `apply`. Top-level `inject` must include `'commands'` (and `'agents'`, `'tools'`, `'systemPrompt'` as used).

### Visible feedback — two distinct channels

1. **Command result (preferred for short status):** return `{ kind: 'success', text: 'Team preset "alpha" selected.' }` or `{ kind: 'error', text: '...' }`. The command adapter renders this **directly in the UI outside model history**; it is **not** sent to the model and costs zero tokens (`dsh-commands/README.md:12, 48, 126-134`). `command/run` / `command/done` are log-only session events; `command/done` carries the outcome and verbatim text.
2. **Assistant turn (model-visible):** `agent.followup(createUserMessage(...))` queues a real follow-up turn and wakes the driver (`dsh-agent/src/runtime-types.ts:290-295`). That message **is model-visible** and becomes the sole ordinary message of its own turn. Use this for `/team-new` to make the Lead discuss requirements before its tool opens the panel.

Command handlers can be `async`; expected domain failures should return `kind:'error'`, while unexpected throws settle as command errors (`dsh-command-goal/src/index.ts:179-188`). Do **not** declare `input.attachments` unless needed — attachments sent to a non-declaring command settle as an error before the handler runs (`dsh-commands/README.md:60`).

### `/team-use`: follow-up + hidden prompt

For `/team-use` the hidden protocol should **not** go through a message at all; it is a system-prompt section (section 3). The command should:
1. write the binding `sessionId -> presetId` to state,
2. return a short `success` text (visible, no model tokens),
3. optionally `agent.followup(...)` a **visible trigger** only if the Lead must react immediately. The hidden prompt reaches the model at the next assembly (first step of that follow-up or the next user turn).

### Assistant follow-up with proper `source` / `form` / `sections`

Declare your own producer kind by module augmentation — same pattern as plan-mode (`dsh-plan-mode/src/index.ts:25-29`):

```ts
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-llm/types'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'team-orchestrator': { kind: 'team-orchestrator' } & ContextFormed
  }
}
```

`ContextFormed` (`dsh-llm/src/message.ts:80-127`) is a discriminated union:

| form | extra required fields | semantics |
|---|---|---|
| omitted | — | opaque context |
| `'instructions'` | — | instructions read from workspace files |
| `'catalog'` | — | catalog of available items |
| `'snapshot'` | `sections: { name: string; text: string }[]` | current state; later snapshot supersedes |
| `'notice'` | `summary: string` (one-line, keep ≤ 120; `boundContextSummary`) | one-off account of what happened |
| `'relay'` | — | another agent's message |
| `'recall'` | — | lifted from another session |

So `sections` is **only** for `form:'snapshot'`. A short status notice is `form:'notice'` + `summary`.

```ts
export const name = 'team-orchestrator'
export const inject = ['commands', 'tools', 'systemPrompt', 'agents']

ctx.commands.register({
  name: 'team-new',
  description: 'Create/choose a team protocol and have the assistant discuss requirements',
  input: { hint: '[<preset-name>]' },
  handler: async ({ agent, rawInput, signal }) => {
    const preset = rawInput.trim()
    try {
      // ... validate/create preset, persist state ...
      agent.followup(createUserMessage({
        content: [{
          type: 'text',
          text: `A team preset "${preset}" is being configured. Before the team panel opens, ` +
                `ask the user concise questions about goals, roles, write scopes and finish criteria. ` +
                `Follow the team-orchestrator protocol in your system instructions.`,
        }],
        source: {
          kind: 'team-orchestrator',
          form: 'notice',
          summary: 'Team preset started — confirm requirements',
        },
      }))
      return { kind: 'success', text: `Team preset "${preset}" started. The assistant will ask a few questions.` }
    } catch (error) {
      return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
    }
  },
})
```

**How the UI classifies this** (`dsh-client-ui-chat/src/client/conversation-nodes/message.ts:93-135`):
- `user/message` with `source.kind === 'user'` → a **human user bubble** (or steering row).
- `user/message` with **any other `source.kind`** → a collapsed **“Context injection”** row (`ContextInjectionRow.tsx:31-95`); header shows the producer label plus, for `notice`, the one-line summary. The full content is expandable.
- `developer/message` → also a collapsed context row (`message.ts:161-181`).

Producer labels come from `contextProducer()` (`event-projection.ts:60-76`): known kinds get labels; an unknown/extensible kind is displayed by its `kind` string. So `'team-orchestrator'` shows up as “Context injection · team-orchestrator · <summary>”. It is **visible in chat** (not hidden), though compact and not a human bubble.

Examples from shipped code:
- `dsh-command-goal/src/index.ts:118-124`: `agent.followup(createUserMessage({ content:[...attachments, text], source:{ kind:'user' } }))` — appears as an ordinary user message.
- `dsh-plan-mode/src/index.ts:275-281`: `agent.steer(createUserMessage({ source:{ kind:'user' } }))`.
- `dsh-plan-mode/src/index.ts:502-510`: `agent.inject(createUserMessage({ source:{ kind:'plan-mode', form:'notice', summary } }))`.

**Pitfall:** do not use `source:{ kind:'user' }` for a synthesized follow-up unless you deliberately want a human-looking bubble (and no provenance). Do not put the hidden protocol into a follow-up: any user/developer message is model-visible and rendered as chat history; only system-prompt sections are hidden.

---

## 2. Tool registration

### Exact 0.4 shape

`ctx.tools.register(tool)` accepts a `ToolDefinition`; first-party tools use `defineTool` from `@deepseek-ai/dsh-tools` (`dsh-tools/README.md:32-64`; `docs/subsystems/tools.md:9-143, 183-236`).

```ts
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { Context } from '@deepseek-ai/cordis'
export const inject = ['tools', ...]

const dispose = ctx.tools.register(defineTool({
  name: 'team_orchestrator',
  description: 'Team-orchestrator protocol pointer: read the protocol before using team features.',
  host: 'independent',                       // no execution-host target
  parameters: {                             // implicit open object root; required: true per property
    action: { type: 'string', enum: ['read_protocol'], required: true, description: 'Action to perform.' },
  },
  output: {
    schema: { type: 'string' },             // canonical value enforced
    render: (_args, value) => [{ type: 'text', text: value }],
  },
  isConcurrencySafe: () => true,            // read-only; optional
  async execute(args, exec) {
    // exec.agent?: Agent, exec.signal: AbortSignal
    return PROTOCOL_TEXT
  },
}))
// wrap in ctx.effect(() => ctx.tools.register(...), 'team-orchestrator.tool')
```

`defineTool` validates/narrows arguments, infers the body return from `output.schema`, and requires `output` (`schema` + `render`, optional `presentationMeta`). Raw `ToolDefinition` (without `defineTool`) is possible: `parameters` is a raw `Record<string, unknown>` JSON Schema and `execute(args: unknown, exec)` validates itself. **Prefer `defineTool`.**

`parameters` DSL: `string | number | integer | boolean | null | array | object | json | oneOf`, with `required: true` on each required property; `{ type:'json' }` for arbitrary JSON; scalar `enum`/`const`. `defineTool` compiles this to raw JSON Schema. A raw full JSON Schema object is accepted only through the raw `ToolDefinition` path, not through `defineTool.parameters`.

`execute` returns only the **canonical JSON value** declared by `output.schema`; `output.render(args, value)` produces the model-facing `ContentBlock[]`. A thrown error becomes `Error: <message>` for the model (`dsh-tools/README.md:189`). `ctx.tools.register()` returns the exact disposer.

`host: 'independent'` is right for a planning/protocol/state tool whose effect doesn't depend on a machine (same as `dsh-tool-agent-team`). Tool `guidance` is discouraged for new tools (`dsh-tools/README.md:64`); the schema itself should describe the tool.

### Is one action-based tool fine?

Yes. There is no tool-count rule; one tool with an `action` enum (plus a tiny handful of parameters) is a normal pattern (the shipped `team_task_update`, `schedule`, `cordis` tools do this). The only model-visible cost is the schema repeated per request. Keep:
- description to one short pointer line (the protocol lives in the tool result / package asset),
- parameter descriptions minimal,
- no `guidance` section, no always-on prompt text.

### How results are returned

- Canonical value: `execute` return; validated against `output.schema`.
- Model content: `output.render(args, value)` (or `projectContent` / `finalizeContent` transforms); the final content is retained as ordinary tool history.
- Tool errors: structured `ToolArgsError` / `ToolContextUnavailableError` etc. from `@deepseek-ai/dsh-tools`; unknown/throwing tools become a failed tool result without ending the turn (`dsh-tools/README.md:139`).
- The protocol text should be read from a bundled asset (`readFileSync(fileURLToPath(new URL('../assets/PROTOCOL.md', import.meta.url)), 'utf8')`), not embedded in the tool description.

**Pitfall:** a tool registered through `ctx.tools` is a global/host tool; if the tool needs the calling session, read `exec.agent` (optional in programmatic calls) and fail clearly when absent. `exec.signal` must be forwarded to async work. `timeoutMs` is declarative only; enforce timeouts via the timeout policy or your own logic.

---

## 3. Hidden prompt injection — recommend **system prompt section (Option A)**

### Option A — `ctx.systemPrompt.section()` (hidden, resume-persistent, replaceable)

Exact API (`dsh-system-prompt/src/index.ts:53-101, 581-600`; README 58-92, 135-147):

```ts
interface PromptSection {
  readonly name: string                       // stable identity across updates/resume/forks
  readonly order: number                      // finite; ascending, tie by code-unit name
  readonly text: string | ((context: AssembleContext) => string)
  readonly interpolate?: boolean              // default true
  readonly complete?: boolean
  readonly replacement?: string               // notice before changed text; '' suppresses
  readonly retirement?: string                // nonempty literal notice when last registration is disposed
}
interface AssembleContext {
  session?: Session
  scope?: ScopeKey
  signal?: AbortSignal
  agent?: Agent                               // augmented in dsh-agent/src/runtime-types.ts:21-29
  modelSelection?: Readonly<ModelSelection>
}
```

`ctx.systemPrompt.section()` returns the exact disposer. **Recommended shape: one global section whose `text` is a callback that selects the bound team prompt by `context.agent.id`** — no per-agent registration lifecycle to manage, and it is re-evaluated on every assembly (the same pattern as `dsh-plan-mode/src/index.ts:183-210` and `dsh-tool-agent-team/src/index.ts:130-135`).

```ts
// top-level inject includes 'systemPrompt', 'agents'
ctx.systemPrompt.section({
  name: 'team-orchestrator:protocol',
  order: ctx.systemPrompt.getSectionOrder('TEAM_POLICY') + 1, // after the built-in team policy
  interpolate: false,                         // protocol text may contain {{...}}; keep literal
  replacement: '',                            // silent replacement on re-apply
  retirement: 'The team-orchestrator protocol no longer applies.',
  text: (context) => {
    const sessionId = context.agent?.id ?? context.session?.id
    if (sessionId === undefined) return ''
    const binding = state.sessions[String(sessionId)]
    if (binding === undefined) return ''
    return state.presets[binding.preset]?.prompt ?? ''
  },
})
```

Semantics, verified from README/source:
- **Hidden from chat:** this text is committed as a `system/message` (source `system-prompt`), not a user/developer/assistant chat row. The Chat projection only builds rows from `user/message`, `developer/message`, assistant/tool events; system prompt has no chat row.
- **Dynamic content:** the `text` callback is evaluated at each `assemble()` — the agent loop calls `assemble(context)` for each proposed step before `agent/pre-step` (README 80). Changing the in-memory binding/prompt changes the next assembly. **No push API is needed**; a change made after an assembly waits for the next assembly/step.
- **How updates reach the model:** the loop compares captured sections with the Session’s committed section projection. Changed text is admitted as an ordinary delta `system/message` update (appended before the next request), optionally preceded by `replacement` (blank suppresses the notice). The model receives it as an updated system-prompt section from the next accepted request. The first admission commits the section before user messages; if unchanged on later assemblies, nothing is re-admitted.
- **Resume:** section identity is by **name**, not by registration instance. On resume the same callback/name evaluates to the same text; the committed section from the Session’s log remains in force and **no duplicate is sent**. If the stored prompt changed while offline, the next assembly sees different text and appends the update with the replacement notice. If the binding vanished, callback returning `''` withdraws the instructions while keeping the source active (README 62, 80).
- **Removal:** (a) for one session: make the callback return `''` — the section retires for that session’s effective text; (b) for all sessions: call the returned disposer (or unload the plugin) — a `retirement` notice is sent to Sessions that previously committed the section, then it leaves the projection. **Pitfall:** disposing the global section retires it for every session that saw the name; do not dispose to remove one session’s prompt.
- **Retirement caveat:** source lifecycle is process-local. If the plugin is removed from the profile while DSH is closed, the old committed prompt can remain in resumed history (README 208-210). Explicit empty-text withdrawal while the plugin is loaded is the reliable removal path.
- **Do not set `complete: true`** — it replaces the entire system prompt; multiple effective complete sections make assembly fail.
- **Set `interpolate: false`** if the protocol can contain `{{...}}`; otherwise unresolved variables fail assembly (README 76, 101, 209).
- **`replacement: ''`** suppresses the model-facing replacement notice for clean re-application. `retirement` must be nonempty.
- **Order:** use `ctx.systemPrompt.getSectionOrder('TEAM_POLICY') + 1` (known order name, as `dsh-tool-agent-team` uses `TEAM_POLICY`) or another stable finite number; don't collide with existing section names.

Per-agent registration variant (if you really need it): obtain the agent in `agent/created`, then
```ts
const fiber = agent.ctx.inject(['systemPrompt'], (scope) => {
  scope.systemPrompt.section({ name: 'team-orchestrator:protocol', order: ..., text: () => prompt, ... })
})
```
(`dsh-file-reference-local/src/index.ts:77-90`). Keep the fiber/disposer keyed by agent; `agent.ctx` registrations unwind on agent disposal, but **do not** rely on that to persist across resume — re-register in `agent/created` (which fires again with `source:'resume'`). Also iterate `ctx.agents.list()` at plugin apply for agents that already exist (`dsh-file-reference-local` does both). This is more lifecycle work than the global callback; recommend the global callback.

### Option B — `agent.inject()` / `developer` messages (not hidden)

- `agent.inject(message)` queues a **user-role** message into the next-step inbox, logs it as `agent/inbox/spliced`, and it enters the next admitted step (`dsh-agent/src/runtime-types.ts:306-314`; `practices.md` 18-19). It is **durable and model-visible**. In the Web chat it is rendered as a collapsed **context injection row** whenever `source.kind !== 'user'` (`message.ts:93-135`, `ContextInjectionRow.tsx`); with `source.kind === 'user'` it would be a human bubble. So it is **not hidden**. It also does not wake an idle agent (may sit pending until the next follow-up/steer), and cancellation/disposal may discard pending injected context.
- `agent.followup()` is a waking user-role message; visible as a human bubble (`kind:'user'`) or context row (any other kind). This is for the visible “discuss requirements” trigger, not the hidden protocol.
- **Developer messages:** `developer/message` is a real role/event, but in shipped DSH it is produced only by the Agent loop for **tool declaration changes**: `session.append('developer/message', { turn, step, headerSeq, message: createDeveloperMessage({ source:{ kind:'tool-registry' }, content:[...tool-addition, ...tool-removal] }) })` (`dsh-agent-loop/src/agent.ts:704-706`). Session validation requires turn/step/headerSeq and valid tool-addition/removal blocks referencing an earlier request header (`dsh-session-store/src/surface.ts:67-86`; `dsh-session-format-v3-to-v4/src/developer.ts`). There is **no general “hidden developer instruction” append API** for third-party plugins. `appendPluginRecord()` is reserved for experimental packages and new session event types are not safe (`practices.md` 21). Also, developer messages render as context rows in Chat anyway.
- **No official arbitrary hidden-instruction channel** besides the system prompt. (System prompt sections are the intended extension point.)

### Recommendation

Use **Option A** — a single global `ctx.systemPrompt.section` with a dynamic `text(context)` callback over persisted per-session bindings. It is hidden, logged once as a system section, persists across resume by section name, supports silent replacement via `replacement: ''`, and is re-evaluated at every step. Use the command result for the short visible status; use `agent.followup` + custom `source.kind` + `form:'notice'` only when the Lead must start discussing requirements now.

**One subtlety:** if `/team-use` only changes the binding while the agent is idle, the updated prompt is not sent until the next step/turn. There is no hidden way to force a model step without model-visible input. Either accept “applies on next user turn” or send a visible `followup`/`steer` (which may show a context/notice row).

---

## 4. Agent/session lifecycle hooks

### Live agents & session identity

`ctx.agents` (`dsh-agent/src/index.ts` AgentRegistry; live service confirmed):
- `ctx.agents.get(sessionId)` → live `Agent | undefined`
- `ctx.agents.list()` → live `Agent[]`
- `agent.id` is the `SessionId`; `agent.session.id` is the same. `agent.session` is the live durable `Session` (log is source of truth).
- `agent.ctx` is agent-scoped context; registrations are agent-local and unwind on disposal.
- `agent.options` (provider/model live accessors), `agent.status`, `agent.ctx`.

### Created / disposed / resume

`agent/created` (serial, awaited before creation resolves; queued work waits) (`dsh-agent/src/runtime-types.ts:318-343`):
```ts
ctx.on('agent/created', async ({ agent, source, signal }) => {
  // source: 'startup' | 'resume' | 'clear' | 'compact'
})
```
`SessionStartSource = 'startup' | 'resume' | 'clear' | 'compact'` (`runtime-types.ts:187`). A resume fires `agent/created` with `source: 'resume'` and the **same session id**. `agent/disposed` fires after driver quiescence and scoped-registration unwind, before session detachment; clean live-only maps here, **do not delete persistent bindings**.

Because agents created before the plugin loaded never emit `agent/created`, sync at apply: `for (const agent of ctx.agents.list()) ...` (same pattern as `dsh-tool-agent-team/src/index.ts:121, 261`).

For a global system-prompt section, no per-agent registration is needed: the callback simply reads `context.agent.id`; resume works automatically. If using per-agent `agent.ctx`, re-install in `agent/created`.

### User-turn boundaries

- `agent/pre-step` (waterfall) — proposed step, messages being claimed, turn/step/signal; can reject or replace messages (`runtime-types.ts:404-416`). **Do not use it to add tools/text**; it's for message/step decisions.
- `agent/turn-stopping` (serial) — turn about to close; listener may `agent.steer(...)` to keep it open (`runtime-types.ts:470-487`).
- `session/event` (post-commit emit) — inspect durable events: `turn/start`, `turn/end`, `step/start`, `step/end`, `user/message`, `assistant/message`, `tool/result`, `system/message`, `agent/inbox/spliced`, `request/header`, etc. (`dsh-session/src/types.ts`; live Event catalog). Use this for auditing/notification; avoid rescanning full logs.
- `ctx.agents.turnBoundaryOf(session)` → `{ openTurnStartSeq, lastStepStartSeq, lastStepBoundary, lastTurn }` (no polling).
- `agent/status` (`idle`/`running`); `agent.whenIdle()`.
- `session/created` / `session/disposed` are read-only creation/removal announcements for the store; `session/flush` is an awaited durability checkpoint.
- For durable per-session derived UI state, the official route is `ctx.sessionProjections.register()` (pure `apply(state,event)`, `stateOf()`, optional `wire.view` for Client). `practices.md` 24-28. Use this for values derivable from session events. **Our preset binding is plugin-owned state, not a session event**, so keep it in the state file keyed by session id and expose it to the UI via a host route/RPC or a projection that reads the binding.

### Resume / re-apply design

1. At plugin `apply`, load `state.json` synchronously (small) and register the global system prompt section.
2. `/team-use` writes `state.sessions[sessionId] = { preset }` and persists; returns status. Next assembly picks up the new prompt.
3. On `agent/created` with `source==='resume'` (or `'startup'`, `'clear'`, `'compact'`), refresh live maps / publish UI state. The section callback already sees the binding; no explicit “re-inject” is required. If `state.json` changed externally, reload at `agent/created` before the first assembly.
4. If a preset prompt is edited/re-applied, update the preset in state; next assembly sends the changed section with `replacement: ''` (silent). If the binding changed to a different preset, same mechanism.
5. `agent/disposed`: drop live entries only.

`session/event` is unfiltered by default? Scope-filtered for agent-scoped listeners; register on the global `ctx` for all sessions (or on `agent.ctx` for one). Use `{ global: true }` where relevant (e.g. `dsh-tool-agent-team/src/index.ts:128`).

**Pitfall:** a new session (fork/clear) gets a new `SessionId`; copy the binding only if you explicitly want inheritance. “Resume” preserves the id; “fork” does not necessarily. Bindings keyed by session id are the safe unit.

---

## 5. Storage for global presets + per-session bindings

### Recommended: plugin-owned JSON under DSH home `data/` category

DSH home resolution (`@deepseek-ai/dsh-home-paths/README.md:34-55`):
- `resolveDshHome()` = explicit override, else `$DSH_HOME`, else `~/.dsh`. Here `DSH_HOME=%USERPROFILE%\.dsh`.
- New files under the home use `dshPath(category, ...segments)`, with the **owner directory name first** (package name without the `@deepseek-ai/dsh-` prefix). Categories: `config` for human config, `data` for records whose loss loses user work, `state` for replaceable logs/ids/cache-like records, `cache`, `backup`.
- A preset library + per-session bindings are user work → **`data`**. So:
  ```ts
  import { dshPath } from '@deepseek-ai/dsh-home-paths'
  const STATE_FILE = dshPath('data', 'team-orchestrator', 'state.json')
  // => %USERPROFILE%\.dsh\data\team-orchestrator\state.json
  ```
  The requested `%USERPROFILE%\.dsh\team-orchestrator\state.json` works mechanically but is **not** the DSH home convention. Prefer `~/.dsh/data/team-orchestrator/state.json`. (`dsh-home-paths` is a direct library dependency, not a Cordis service; there is no `ctx.homePaths`.)
- Host plugins may write there: it is the documented home category mechanism; `dsh-atomic-write` is the supported atomic writer. Existing plugins in this workspace write under `~/.dsh`, but new files should follow `dshPath`.
- Robustness: `writeFileAtomic` (same-directory temp + rename; Windows retries transient EACCES/EBUSY/EPERM; parent dirs created; requires explicit `mode`) and `withFileLock` for read-modify-write across processes (`dsh-atomic-write/README.md:28-63`).

Suggested state schema:
```json
{
  "version": 1,
  "presets": {
    "alpha": { "name": "alpha", "prompt": "FULL PROTOCOL PROMPT", "createdAt": 0, "updatedAt": 0 }
  },
  "sessions": {
    "<sessionId>": { "preset": "alpha", "appliedAt": 0, "revision": 1 }
  }
}
```

```ts
import { readFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { writeFileAtomic, withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { dshPath } from '@deepseek-ai/dsh-home-paths'

const file = dshPath('data', 'team-orchestrator', 'state.json')

function load(): State {
  try {
    const raw = readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw)
    // validate version + shape; on malformed, rename to state.json.corrupt-<ts> and start empty
    return normalize(parsed)
  } catch (error: any) {
    if (error?.code === 'ENOENT') return { version: 1, presets: {}, sessions: {} }
    throw error // or backup + fresh, depending on desired resilience
  }
}

async function commit(state: State): Promise<void> {
  mkdirSync(dirname(file), { recursive: true })        // withFileLock requires existing parent
  await withFileLock(file, async () => {
    await writeFileAtomic(file, JSON.stringify(state, null, 2), { mode: 0o600 })
  }, { waitMs: 5000 })                                  // waitMs per-call; default 2s
}
```
Keep an in-memory `state` for the synchronous section callback; write-through on every binding/preset change. Load synchronously at `apply` for deterministic prompt assembly; keep backup-on-corrupt so a bad file never bricks the plugin. Use `withFileLock` around the read-modify-write if other processes could write the same file; readers need no lock (atomic rename). `writeFileAtomic` does **not** fsync (crash durability is best-effort) — acceptable for this state; session logs remain authoritative for history.

### Alternative: `ctx.storageDomain` / `storage-json`

Both `storage` and `storageDomain` are live in this profile. The domain API (`ctx.storageDomain.open(spec)`, live Inspect; `dsh-storage-json/README.md`) gives typed tables, atomic writes, and `domain/changed` events, but requires:
```ts
import { defineDomain } from '@deepseek-ai/dsh-storage-domain' // zod schemas
const domain = await ctx.storageDomain.open({
  name: 'team-orchestrator', version: 1, layout: 'single',
  tables: {
    presets: { valueSchema: PresetSchema },
    bindings: { valueSchema: BindingSchema },
  },
})
// domain.table('presets').put(key, value); domain.table('bindings').get(sessionId)
```
It is a good choice if you want DSH-managed atomic storage and domain change events, but it adds a zod schema dependency and requires the domain/backend stack (present here, but not guaranteed in every profile). For a simple, portable, inspectable state file, the direct JSON under `dshPath('data', …)` is recommended. The backend `single` layout rewrites the whole unit per write; fine for a small preset library.

`session/workspace` logs are not appropriate for plugin state: don't add custom session events; `appendPluginRecord` is experimental-only.

---

## 6. Prompt read-modify-diff with a model

### What exists

- `ctx.auxiliaryModel` (live; `@deepseek-ai/dsh-auxiliary-model`): a slot registry for task preferences. Use `AuxiliaryModel.bindSlot(ctx, task, page)` to declare a task (e.g. `team-prompt-edit`), then `slot.resolve(primary?, signal)` → `{ route, requestedEffort?, configure }`. It reads the shared auxiliary model from **Settings → Models** and the task override row `auxiliary-model-<id>` (README 30-67; `src/index.ts:36-159`).
- `ctx.llm` (live): `ctx.llm.stream(options: GenerateOptions)` streams raw chunks; `ctx.llm.prepareCall(config, signal?, configure?)` returns a one-shot `{ config, stream(options), ... }` bound to the adapter registration (needed to apply `configure`/effort/validation). `GenerateOptions` includes `provider`, `model`, `messages`, `system?`, `maxTokens?`, `reasoningEffort?`, `signal?`, `purpose?`, `sessionId?` (`dsh-llm/src/types.ts:571-623`; live Inspect).
- No higher-level “complete this prompt” service exists. The supported pattern is slot + prepareCall/stream, or direct `ctx.llm.stream`.

### Canonical call (honors auxiliary-model provider/model + effort policy)

Pattern from `dsh-session-title-llm/src/index.ts:167-175, 216-265` and `dsh-experimental-translator/src/llm.ts:44-90`:

```ts
import { AuxiliaryModel } from '@deepseek-ai/dsh-auxiliary-model'
import { BlockAssembler, type GenerateOptions, type RequestUserInput } from '@deepseek-ai/dsh-llm'
import type { Context } from '@deepseek-ai/cordis'

// declare once per plugin lifetime (page 'bundle' gives a visible Plugins row; 'builtin' is hidden)
const slot = AuxiliaryModel.bindSlot(ctx, {
  id: 'team-prompt-edit',
  label: { en: 'Team prompt edits', zh: '团队提示词更新' },
  defaultModel: 'auxiliary',     // 'primary' | 'auxiliary' | { provider, model }
  defaultEffort: 'lowest',
  notice: 'sessionLog',
}, 'bundle')

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap { 'team-prompt-edit': true }
}

async function editPromptWithModel(ctx: Context, primary: { provider: string; model: string },
  input: string, signal: AbortSignal): Promise<string> {
  const selection = await slot.resolve(primary, signal)     // slot.resolve(() => primary) for lazy
  const call = await ctx.llm.prepareCall(
    { ...selection.route, maxTokens: 2000 },                // provider + model + controls
    signal,
    selection.configure,                                    // applies task effort policy
  )
  const options: GenerateOptions = {
    ...call.config,                                         // MUST keep prepared config unchanged
    system: 'You update a hand-edited protocol prompt. Return only the complete revised prompt.',
    messages: [{ role: 'user', content: [{ type: 'text', text: input }] }],
    purpose: 'team-prompt-edit',
    signal,
  }
  signal.throwIfAborted()
  const assembler = new BlockAssembler()
  for await (const chunk of call.stream(options)) {
    signal.throwIfAborted()
    assembler.push(chunk)
  }
  signal.throwIfAborted()
  if (assembler.finish.kind !== 'stop') {
    const reason = assembler.finish
    throw new Error(reason.kind === 'error' || reason.kind === 'aborted'
      ? reason.failure.message : `prompt edit did not finish normally: ${reason.kind}`)
  }
  const text = assembler.blocks()
    .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
    .map(b => b.text).join('')
  if (text.trim() === '') throw new Error('empty prompt-edit response')
  return text
}
```

Notes:
- `primary` should be the current conversation's provider/model. Where to read it: `agent.options.provider/model` (live accessors) or the session's `modelSelection` projection. `slot.resolve` accepts a route directly or a lazy function; with `defaultModel:'auxiliary'` the primary is only a fallback, but pass it when available. Missing required primary raises `AUXILIARY_MODEL_UNAVAILABLE`; catch and fall back.
- **Purpose declaration:** `LlmRequestPurposeMap` is empty by default; adding your purpose via module augmentation (`'team-prompt-edit': true`) matches the translator pattern. If you omit `purpose`, it's also valid; adapters just don't get the classification.
- **`prepareCall` / `call.stream` contract:** the prepared `config` must be unchanged in `options` (the runtime checks equality; otherwise `INVALID_PREPARED_CALL`). A prepared call dispatches **once**. `call.config` includes the resolved provider/model/effort/maxTokens; always spread it and only add non-config fields. `ctx.llm.stream(options)` is the simpler direct alternative when you already have a fixed provider/model and accept adapter defaults (no slot effort validation): it also returns `AsyncIterable<StreamChunk>` and normalizes failures to terminal `error`/`aborted` finish chunks.
- **Collecting text:** `BlockAssembler` from `@deepseek-ai/dsh-llm`; push every chunk; check `assembler.finish`; filter `block.type === 'text'` to exclude `reasoning` blocks. Each auxiliary call is an ordinary one-shot; no session/turn is created. If you pass `sessionId`, it only stamps routing metadata.
- **UI/task preference:** a third-party bundle should supply a preference row named `auxiliary-model-team-prompt-edit` (id prefix `auxiliary-model-`) with plugin `name: '@deepseek-ai/dsh-auxiliary-model/slot'` so the task appears/overrides; if the row is missing/disabled, the slot warns once and uses declared defaults (`dsh-auxiliary-model/README.md:62-66`; `src/index.ts:132-159`). With `page:'bundle'`, the row id is derived from the plugin entry id (`src/index.ts:132-135`).
- **Cancellation/timeouts:** pass the command `signal` or a deadline (`@deepseek-ai/dsh-timeout` `deadline(signal, ms, code)` like the translator/title code) and `throwIfAborted()` before/after awaits. Auxiliary calls can be slow/fail; never let them hang the command without cancellation.

### Simpler fallback (recommended safety net)

If the auxiliary model is unavailable, misconfigured, times out, or returns unwanted output, **do not block the feature**:
1. **Deterministic local diff/merge:** compute a structural diff of the current prompt vs the user's hand-edited text (line or heading/node-based). If the edit is a full replacement, just store the edited text as the new prompt. If the UI sends per-node diffs, apply those diffs deterministically to the stored prompt; validate the result (non-empty, expected headings) and save.
2. Show a status like “Stored your edit as-is; model refinement skipped (unavailable).”
3. Only when a model is available and the user asks for “AI refinement”, run the call above; present the proposed prompt and require explicit accept before overwriting the stored preset.

Tradeoff: the deterministic path is local, free, repeatable, and offline-safe, but cannot reconcile semantic conflicts or improve wording; the model path can reason over node diffs but costs tokens/latency, is nondeterministic, and may invent content. Make the model a **proposer**, never the sole writer: keep the hand-edited source, show the diff of the model's proposal, and let the user accept. Node-diff state can be serialized into the user message as a compact tree (path + old/new text); the full old prompt and edited prompt should both be included for context, bounded to a configurable max size.

---

## 7. Keeping always-on model context tiny

### `ToolSchema.deferLoading` — real, but not a simple switch for this tool

- `ToolSchema` has `deferLoading?: true` (`dsh-llm/src/types.ts:527-545`), `defineTool(..., { deferLoading: true }?)` accepts it and `projectToolSchema`/`defineTool` preserve it (`dsh-tools/src/schema.ts:500-501, 600, 648-651`; `dsh-tools/README.md:211`).
- It is a **provider-level deferred declaration** (“Anthropic `defer_loading` terminology”); the DeepSeek adapter serializes `defer_loading: true` (`dsh-llm-deepseek/src/serialize.ts:165`). But it only works on routes that declare `toolUpdate: 'in-history' | 'addition-only'` (`dsh-llm-deepseek/src/types.ts:34-48`). Without route support, `projectToolUpdates` strips `deferLoading` and sends the tool immediately (`dsh-llm/src/content.ts:377-384`).
- A deferred declaration is **not automatically callable**: it is activated by a later `tool-addition` developer-message block (`projectedHistory.tools.filter(t => !t.deferLoading)` = offered; additions activate deferred definitions; `content.ts:358-405`; `dsh-session-store/src/surface.ts:79-86`). The framework only produces those additions when a per-Agent tool provider adds tools mid-session (`AgentToolRegistry.set(agent, names)`; e.g. MCP on-demand loader). For a statically registered tool, `deferLoading:true` would keep it unactivated/unavailable until some addition record exists. **Do not use it as “load description lazily” for our single tool.**
- Real on-demand pattern used by MCP: one loader tool (`mcp__<server>__load_tools`) + per-agent additions + prompt catalog; complex, not needed for one small tool.

### Skills — a real on-demand path

If `dsh-skill` + `dsh-tool-skill` are mounted (they are here; this session has a skill catalog and `skill` tool), a plugin can register an in-memory runtime skill:
```ts
ctx.skills.register({
  name: 'team-orchestrator-protocol',
  description: 'Read before using team-orchestrator team features.',
  source: 'runtime',              // required by SkillRegistration; provider defaults to 'runtime'
  content: PROTOCOL_TEXT,         // full protocol body
  invocation: { modelInvocable: true, userInvocable: false },
})
```
(`dsh-skill/src/index.ts:102-108, 467-488`; example `dsh-cua/src/skill.ts:33-40`; README 48-62.) The model sees a **durable user-role catalog** line (`<available_skills>` with name + capped description; `dsh-tool-skill/README.md:136-149`), then calls the existing `skill` tool with the exact name to load the full `<skill_content>`. This adds only one catalog line (plus the shared catalog header) to always-on context and no new tool schema; the catalog is durable/updated when membership changes. It depends on the skills stack being composed and does not provide custom actions/state; only read/instructions. If the plugin must be self-contained and provide a custom action tool, a normal tiny tool is simpler and more reliable.

### Recommendation

- Use **one normal tiny tool** (`team_orchestrator`) with a one-line description and a minimal `action` enum. Its description is the pointer; `action:'read_protocol'` returns the full protocol text from a bundled asset. Do **not** set `deferLoading` and do **not** add `guidance`; keep parameter descriptions short. This is ~a few dozen tokens per request and is always callable.
- Optionally register the same protocol as a runtime skill so the model can also load it through the existing `skill` tool (zero new tool schema, +1 catalog line). Pick one primary discovery path to avoid duplicate instructions; if both exist, the protocol text should say which one is authoritative. For the stated requirement (“one minimal model-facing tool whose description is only a short pointer”), the tiny tool is the direct fit.

---

## Quick reference: recommended host shape

```ts
export const name = 'team-orchestrator'
export const inject = ['commands', 'tools', 'systemPrompt', 'agents'] // add 'skills'/'llm'/'auxiliaryModel' as used

export function apply(ctx: Context) {
  const state = loadStateSync(dshPath('data', 'team-orchestrator', 'state.json'))

  // hidden prompt, one global dynamic section; persists across resume by name
  ctx.systemPrompt.section({
    name: 'team-orchestrator:protocol',
    order: ctx.systemPrompt.getSectionOrder('TEAM_POLICY') + 1,
    interpolate: false,
    replacement: '',
    retirement: 'The team-orchestrator protocol no longer applies.',
    text: (context) => {
      const id = context.agent?.id ?? context.session?.id
      return id === undefined ? '' : promptFor(state, String(id))
    },
  })

  // tiny on-demand tool
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'team_orchestrator',
    description: 'Team-orchestrator protocol pointer: read the protocol before using team features.',
    host: 'independent',
    parameters: {
      action: { type: 'string', enum: ['read_protocol'], required: true, description: 'Action to perform.' },
    },
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
    isConcurrencySafe: () => true,
    execute: async () => PROTOCOL_TEXT,
  })), 'team-orchestrator.tool')

  // slash commands
  ctx.commands.register({ name: 'team-new', description: '...', input: { hint: '[<preset-name>]' }, handler: onTeamNew })
  ctx.commands.register({ name: 'team-use', description: '...', input: { hint: '<preset-name>' }, handler: onTeamUse })

  // existing live agents (plugin may load after them)
  for (const agent of ctx.agents.list()) syncLive(agent)
  ctx.on('agent/created', ({ agent, source }) => syncLive(agent, source))
  ctx.on('agent/disposed', ({ agent }) => dropLive(agent))
}
```

---

## Pitfalls checklist

1. **Top-level `inject` must list every `ctx.<service>` you touch** (`commands`, `tools`, `systemPrompt`, `agents`, `llm`, `auxiliaryModel`, `skills`). Missing inject → runtime “cannot get property … without inject”. (`AGENTS.md` 规矩 4; `practices.md` 20.)
2. **Do not add custom session event types**; only derive from existing events or keep plugin state outside the log. `appendPluginRecord` is experimental and not a third-party persistence API.
3. **System prompt section:** use stable `name`, finite `order`, nonempty `retirement`, `interpolate: false` for literal protocol text, `replacement: ''` for silent updates. Don't dispose globally to remove one session.
4. **Re-apply timing:** changing state doesn't push immediately; next assembly/step applies. Use a visible follow-up/steer only if the agent must act now.
5. **`agent.inject` / `followup` are model-visible and show in chat** as human bubbles (`kind:'user'`) or context rows (other kinds). The hidden protocol must not be placed there.
6. **`developer/message` is not a general hidden-instruction API**; it's tool-registry change records validated against turn/step/headerSeq.
7. **Tool `deferLoading: true` is not a lazy-description switch**; it needs a toolUpdate-capable route and an addition record to activate. Use a tiny normal tool or a runtime skill.
8. **State file:** use `dshPath('data','team-orchestrator','state.json')`, `writeFileAtomic` with mode, `withFileLock` for read-modify-write; create parent dir before lock. Handle ENOENT/malformed JSON; back up corrupt file.
9. **Auxiliary call:** `call.config` must stay unchanged in `call.stream(options)`; prepared call is one-shot; collect text with `BlockAssembler`, check `finish.kind === 'stop'`; declare `purpose` via `LlmRequestPurposeMap` if used. Always have a deterministic fallback.
10. **`agent/created` fires on resume** (`source:'resume'`) but not for agents already live when the plugin loads — sync `ctx.agents.list()` at apply. Bindings keyed by session id survive resume; forks get new ids.
11. **Command/UI distinction:** command result text is visible and free (not model history); follow-up messages are model-visible. Use the former for status, the latter only for the discussion turn.
12. **Skill stack optional:** `ctx.skills.register` requires `dsh-skill`; guard with `ctx.inject`/optional service if the bundle must work without it.
