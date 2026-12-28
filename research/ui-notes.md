# DSH 0.4.0-rc.1 — plugin UI API notes for `dsh-team-orchestrator`

Scope: client plugin contract, right-sidebar page type + auto-open, host→client signalling, tab body props,
theme/icons, model catalog. Verified against the **installed** 0.4.0-rc.1 in
`%USERPROFILE%\AppData\Local\Programs\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\`
("`$PKG`" below) and the running desktop profile (`DSH_PROFILE=desktop`).
Read-only research; nothing was installed or modified.

## TL;DR — the five things that matter

1. **Right-sidebar tab = two registrations, both inside `ctx.inject(['sidebarRight','sidebarRightTabs'], scope => …)`:**
   `scope.get('sidebarRightTabs').register({id, kind, title, guide, keepMounted:true, …})` then
   `scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({name:'sidebar.right.pane.tab', key: <definition.id>}, Body))`.
   The key is the **definition `id`**, not `kind`. `sidebarRight`/`sidebarRightTabs` are **provided dynamically**
   (`ctx.reflect.provide`) and are **not listed by `cordis_inspect` Client `Service`**, yet they exist at runtime.
   Proven working third-party example already installed in this profile: **`dsh-memj`** (`adapt-memj-030/src/client/index.tsx:86-88, 173-237`).
2. **Opening:** `scope.get('sidebarRight').openTab(kind, { params })` acts on the **on-screen** session; it **throws**
   `sidebarRight: no session surface is mounted` when no session is on screen (`service.ts:1015-1025`).
   The on-screen session is the observable **`ctx.sidebarRight.mounted`** (`ObservableSnapshot<SessionId|undefined>`,
   `getSnapshot()` / `subscribe()`); inside a tab body the slot injects a standard **`sessionId`** prop.
   A **plain `setInterval` started in `apply`/`ctx.inject` can open the tab** — it is not tied to React; just check
   `mounted.getSnapshot()` and retry/catch. `openTabIn(sessionId, kind)` works for any adopted session without the
   on-screen restriction.
3. **Host→client:** simplest robust path for this plugin is **polling one host HTTP route** from an effect in `apply`
   (plus `visibilitychange` refresh). `/plugins/<pkg>/…` routes registered with `ctx.webServer.register({kind:'exact',
   path, handler})` are reachable from the page with relative same-origin `fetch` — **proven in production by
   `dsh-approval-workspace` (client.js:336,392,621; index.js:417-505) and `dsh-memj`** (`/plugins/dsh-memj/api/*`).
   A `ctx.remote` namespace exists, but its capability set is fixed at build time by `dsh-api-remotes`; a plain-JS
   third-party plugin should not expect to add one. SSE is a working alternative (`dsh-notify`, `/plugins/dsh-notify/events`)
   if you need push; polling is simpler and enough for "open panel / model fell back".
4. **Tab body props:** `function Body(props)` receives `props.sessionId`, `useSession`, `useProjection`, `useTheme`,
   `useMobile`, `useSessions`, … (session standard kit) **plus `props.useTabInfo()`**, which returns
   `{ sidebar:{expanded,fullscreen}, panel:{id,isFloating}, tab }` where `tab` = TabRecord +
   `{visible, navigation:{address,params,revision,…}, signal, actions:{openTab,openResource,close,bindCommands}}`.
   `tab.navigation.params` is what `openTab(kind,{params})` passed. Declare `keepMounted:true` on the type to keep the
   body mounted through hide / session switch / docking; state inside the body is per-session (session-scoped slot).
5. **Models:** host has `ctx.llm.listProviders()` (sync, `LlmProviderInfo[] {id,name}`), `await ctx.llm.listModels(provider)`
   (`LlmModelInfo[] {provider,id,name,description?,inputModalities?,badge?}`), `await ctx.llm.resolveModelInfo(provider,
   model, signal?)` (`LlmResolvedModelInfo` with `context`, `defaultMaxTokens`, `reasoning:{efforts,defaultEffort}`).
   **Recommended for a plain-JS plugin: a host route `/plugins/dsh-team-orchestrator/models` that calls those** and
   returns `{groups:[{id,name,models:[…]}]}`; client fetches it. Client-side alternative:
   `ctx.modelDirectories.catalogState` / `readCatalog()` / `refreshCatalog()` from `dsh-client-ui-model-selection`
   (`src/client/service.ts:66-79`, `catalog.ts:9-13`) — richer (reasoning efforts, localized groups) but that service
   did **not** appear in the live inspect catalog and the plugin is an optional ordering dependency.

---

## 1. Client plugin contract (0.4.0-rc.1)

A plain-JS browser bundle is a classic script that registers a lazy factory. Working template (copied from
`dsh-approval-workspace/client.js:11-20, 620-639` and `dsh-notify-030/client.js:33-63`, both loaded in the desktop
profile):

```js
window.__ModuleLoader__.load({
  id: 'dsh-team-orchestrator',            // must equal the package name (the browser module identity)
  factory(require) {                      // REQUIRED parameter: it is the only way to get React etc.
    const React = require('react')
    const h = React.createElement

    return {
      // client service short names (NOT package names). cordis waits until all are present,
      // then calls apply(ctx) with a ctx that can read them.
      inject: ['slots', 'locale'],
      apply(ctx) {
        // ...see §2
      },
    }
  },
})
```

- `factory` receives a CommonJS-shaped `require`; the module body must not use static `import`. `react` is in the
  shared baseline table. Do **not** `require('@deepseek-ai/dsh-client-ui-primitives')` or other client packages as
  modules — `references/practices.md:36`; copy markup/CSS instead. `dsh.client.external` is only for non-baseline
  modules a build emits.
- The returned object is the plugin: `{ inject, apply }` (also `name` allowed). `inject` entries are **client service
  short names** (`slots`, `locale`, `sessions`, `theme`, …). Filling a package name there leaves the entry pending
  (see dsh-notify comment lines 52-63). Cordis waits for declared services; a missing service means `apply` never
  runs — no throw. That is why version/capability-dependent features should use `ctx.inject([...], cb)` rather than
  top-level `inject`.
- Top-level `inject` only grants direct `ctx.<service>` property access. `ctx.inject(['a','b'], scope => …)` gives a
  **derived `ctx`** with those services; inside the callback use `scope.get('name')` / `scope.<name>` and register
  effects with `scope.effect(fn, label)`. The callback runs only when **all** named services are present; it never
  runs otherwise. This is how `dsh-memj` treats `sidebarRight`/`sidebarRightTabs` (lines 175-188) so older DSH builds
  and browser-only setups are unaffected.
- `ctx.effect(() => disposer, 'label')` is the ownership primitive: HMR / unload runs the disposer. Timers, fetches,
  listeners, slot registrations and tab-type registrations all belong in effects.

## 2. Right-sidebar page type + body + guide (two stages)

Source of truth: `$PKG/dsh-client-ui-sidebar-right/README.md` "Extension seats" (lines 82-92), `ctx.sidebarRight`
(94-118), "The guide" (131-142); `src/client/tab-registry.ts` (`register` at 233-261, `SidebarRightGuideEntry`
42-63); `src/client/contract/slots.ts:43-48, 170-194`; `src/client/index.ts:74, 187-188, 236-317`.

Stage 1 — the **type** (static declaration, no runtime hook):

```ts
ctx.sidebarRightTabs.register({
  id: 'dsh-team-orchestrator/panel',   // implementation identity, unique across ALL registrations; also the slot key
  kind: 'teamOrchestrator',            // what openTab(kind) names; unique per band (extension may shadow builtin)
  priority: 'extension',               // default when omitted; 'builtin' | 'fallback' for shipped types
  keepMounted: true,                   // keep initialized body mounted across hide / session switch / docking
  title: () => '团队编排',              // captured when the tab opens; live title needs the title seat, below
  guide: [{                            // optional: appears in the sidebar's "+" / guide page
    id: 'team',                        // unique within this provider
    order: 60,                         // ascending
    title: () => '团队编排',
    description: () => '打开团队编排面板',
    // icon: OptionalComponent,         // ComponentType<IconProps>; omit => guide draws a cube placeholder
  }],
})                                       // returns a disposer; call inside scope.effect
```

Rules from `tab-registry.ts`: a duplicate `id` throws; same-kind collision in the same band throws; a kind holds at
most one `builtin` + one `extension`; `multiple: true` makes each open a distinct instance (terminals); ordinary pages
dedupe per pane. The type registration `id` is the key for both body and title slots. A `keepMounted` body also
survives session switches (README 125, 63).

Stage 2 — the **body** (`sidebar.right.pane.tab`, keyed, session-scoped):

```js
scope.slots.inject('sidebar.right.pane.tab', () =>
  scope.slots.register({
    name: 'sidebar.right.pane.tab',
    key: 'dsh-team-orchestrator/panel',   // === definition.id
    locale: 'teamOrchestrator',           // optional; copy ns registered via ctx.locale.register
    // store: <defineStore handle>,         // optional
    // inject: (sessionId, actions) => ({ … }),  // optional per-session business props / hooks
    // children: { … },                      // optional child slots you render
  }, Body))
```

`sidebar.right.pane.tab` is `kind:'keyed', scope:'session', hookContext: TabHookContext, inject: SidebarRightTabInjected`
(contract/slots.ts:43-48). Live title is optional: register `{name:'sidebar.right.pane.tab.title', key: id}`;
without it the captured `title()` text is shown. Guide replacements (`sidebar.right.tab.guide`, chain) and tab-menu
items (`sidebar.right.tab.menu.item`, list) are extra seats; we do not need them for v1.

### Minimal `apply(ctx)` (plain JS, combines §2 + §3)

```js
const PKG = 'dsh-team-orchestrator'
const KIND = 'teamOrchestrator'
const TYPE_ID = 'dsh-team-orchestrator/panel'
const ROUTE_PENDING = `/plugins/${PKG}/ui/pending`
const ROUTE_ACK = `/plugins/${PKG}/ui/ack`

function Body(props) {
  const { sessionId, useTabInfo } = props
  const { tab, panel, sidebar } = useTabInfo()
  const params = tab.navigation.params || {}          // what openTab(kind,{params}) passed
  // read/commit editor state through host routes keyed by sessionId (see §4); keep local UI state in useState.
  return h('div', { className: 'dto-root', 'data-session': sessionId, 'data-request': params.requestId || '' }, /* … */)
}

return {
  inject: ['slots', 'locale'],
  apply(ctx) {
    ctx.effect(() => ctx.locale.register('teamOrchestrator', { zh, en }), 'team-orchestrator: locale')

    ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scope) => {
      const tabs = scope.get('sidebarRightTabs')
      const nav = scope.get('sidebarRight')
      if (!tabs || !nav) return

      // stage 1 — type
      scope.effect(() => tabs.register({
        id: TYPE_ID, kind: KIND, priority: 'extension', keepMounted: true,
        title: () => '团队编排',
        guide: [{ id: 'team', order: 60, title: () => '团队编排', description: () => '打开团队编排面板' }],
      }), 'team-orchestrator: tab type')

      // stage 2 — body
      scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () =>
        scope.slots.register({ name: 'sidebar.right.pane.tab', key: TYPE_ID, locale: 'teamOrchestrator' }, Body)
      ), 'team-orchestrator: tab body')

      // auto-open poller — non-React, lives as long as the services do
      scope.effect(() => {
        const seen = new Set()
        let timer = null, stopped = false, busy = false
        const ack = (sessionId, requestId) => fetch(ROUTE_ACK, {
          method: 'POST', credentials: 'same-origin', cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId, requestId }),
        }).catch(() => {})
        const tick = async () => {
          if (stopped || busy) return
          const sid = nav.mounted.getSnapshot()
          if (sid === undefined) return
          busy = true
          try {
            const res = await fetch(`${ROUTE_PENDING}?sessionId=${encodeURIComponent(sid)}`,
              { cache: 'no-store', credentials: 'same-origin' })
            if (!res.ok) return
            const data = await res.json()
            for (const req of data.requests || []) {
              if (seen.has(req.id)) continue
              try {
                nav.openTab(KIND, { params: { requestId: req.id } })   // foreground, expands column
                seen.add(req.id)
                void ack(sid, req.id)                                  // host removes it from the queue
              } catch (err) {
                // 'no session surface is mounted' — store not committed yet; retry next tick
                break
              }
            }
          } catch { /* network hiccup: retry next tick */ } finally { busy = false }
        }
        tick()
        timer = setInterval(tick, 1000)
        const onVisible = () => { if (document.visibilityState === 'visible') tick() }
        document.addEventListener('visibilitychange', onVisible)
        return () => {
          stopped = true
          clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisible)
        }
      }, 'team-orchestrator: auto-open poller')
    })
  },
}
```

Notes on the snippet:
- `openTab(kind)` with no options lands in the active docked pane, foreground, and expands the column
  (`service.ts:617-672`); an already-open page of the same kind is revealed/deduped per pane. Dedupe locally with
  `seen` so a still-pending request does not re-flash every tick.
- Host route handler must check `req.method` itself; upstream only routes, it does not filter (notify comment 274-275;
  approval-workspace 424-428). Return `405` for wrong methods.
- `nav.mounted.getSnapshot()` can be a `SessionId` while the store is not yet adopted; the `try/catch` + retry covers
  the race described in `service.ts:986-1024`.
- `guide` is optional; for "auto-open" the entry matters only for discoverability. The guide's "+" button is drawn only
  when the pane holds no guide tab (README 52, 142).

## 3. Opening, on-screen session, non-component callers

- `ctx.sidebarRight.openTab(kind, options?)` → acts on the **on-screen** session (`service.ts:471-474`); options extend
  `SidebarRightPlacement` (`paneId`, `preferNewPane`, `replaceTab`, `revealIfOpened`, `openMode`) + `params`
  (`service.ts:160-216`). `replaceTab` takes a `TabId`. Page opens dedupe within the target pane.
- `openTabIn(sessionId, kind, options?)` → returns `TabId | undefined`; works for any **adopted** view; not part of
  `ISidebarRight`'s narrow face but present on the controller (`service.ts:498-501`). `isShowingIn`, `selectIn`,
  `dockIn` likewise. `retain(sessionId, signal)` can keep a background session's sidebar rendered (`service.ts:398`).
- `openTab` throws `sidebarRight: no session surface is mounted` when no session is on screen **or** the store is not
  yet adopted (`service.ts:1015-1025`). Catch and retry; don't treat it as fatal.
- **Current session in `apply` / a poller:** `ctx.sidebarRight.mounted` is `ObservableSnapshot<SessionId|undefined>`
  (`service.ts:241, 340`; the sidebar itself builds it from session selection + `ctx.layout.panelInfo`,
  `src/client/index.ts:115-121`). `mounted.subscribe(fn)` fires only when the on-screen Session changes;
  `getSnapshot()` is the current one. The internal alternative is `ctx.uiSession.adapter.current`
  (`src/client/index.ts:116-117`) — snapshot `.key` is the SessionId. Prefer `mounted`.
- **In a component:** session-scoped slots inject the standard kit; inspect reports `sessionId: SessionId`,
  `useSession`, `useProjection`, `useSessions`, `useTheme`, `useMobile`, `useResource`, … For a **root-scoped** slot
  (e.g. `sidebar.footer.action`) there is no `sessionId` prop — `dsh-memj` used `useSessions` and derived the
  main-view session from `byId[*].retainedBy.mainView > 0` (`index.tsx:279-311`), but for this plugin prefer the
  `sidebarRight.mounted` observable or a session-scoped registration.
- **A non-component poller can open the tab** — `openTab` is plain controller code; nothing requires React context.
  What it must observe is `mounted` (or a session id passed in from host state) and handle the no-surface error.
  `dsh-memj` calls `nav.openTab(...)` from a `BroadcastChannel` handler set up in `ctx.inject` (`index.tsx:663-718`),
  which is exactly this pattern.

## 4. Host↔client signalling (auto-open + model-fallback notice)

### Recommended: one host queue + one polling route

Host side (see `dsh-approval-workspace/index.js:352-505` for a verified 0.4.0-rc.1 route handler shape):

```js
export const name = 'dsh-team-orchestrator'
export const inject = ['webServer', 'llm', 'tools']   // add what the tool/command path really uses

const PKG = 'dsh-team-orchestrator'
const pending = new Map()            // sessionId -> Map<requestId, {id, createdAt, kind, payload}>
let seq = 0

export function apply(ctx) {
  ctx.effect(() => {
    const disposers = [
      ctx.webServer.register({
        kind: 'exact',
        path: `/plugins/${PKG}/ui/pending`,
        handler: (req, res) => {
          if (req.method !== 'GET') { res.writeHead(405); res.end(); return }
          const url = new URL(req.url ?? '/', 'http://localhost')
          const sid = url.searchParams.get('sessionId') || ''
          const now = Date.now()
          const out = []
          for (const [id, m] of [...(pending.get(sid) || new Map())]) {
            if (now - m.createdAt > 60_000) { pending.get(sid).delete(id); continue }  // stale guard
            out.push({ id, kind: m.kind, payload: m.payload })
          }
          sendJson(res, 200, { requests: out })
        },
      }),
      ctx.webServer.register({
        kind: 'exact',
        path: `/plugins/${PKG}/ui/ack`,
        handler: async (req, res) => {
          if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
          const body = await readJsonBody(req)
          pending.get(body?.sessionId)?.delete(body?.requestId)
          sendJson(res, 200, { ok: true })
        },
      }),
    ]
    return () => { for (const d of disposers) { try { d() } catch {} } }
  }, 'team-orchestrator: routes')

  // from a tool/command handler, after resolving the session id:
  //   pending.get(sessionId) ?? pending.set(sessionId, new Map())
  //   pending.get(sessionId).set(`open-${++seq}`, { createdAt: Date.now(), kind: 'open', payload: {...} })
}
```

- `ctx.webServer.register({kind:'exact', path, handler})` is the correct registration; **`prefix` routes are treated as
  static assets and POST gets 405** (AGENTS.md rule 3, verified earlier). Handler sees `(req, res, peer?)`.
- **Auth:** 0.4.0-rc.1 WebServer routes have an `auth` policy that defaults to **`required`** (a live Peer, supplied by
  Connection, with source checks) — `dsh-host-webserver/README.md:63-67`. No `auth` field is needed; browser
  same-origin `fetch` (cookies/credentials attached) is admitted. `dsh-approval-workspace` does exactly this with
  `credentials` omitted and works in the desktop profile; `dsh-notify` uses `credentials:'same-origin'`. Do **not**
  set `auth:'anonymous'` for anything stateful. Keep secrets out of response bodies anyway (this is the local/relay
  origin; a relay can expose the port).
- `readJsonBody` / `sendJson` helpers can be copied from `dsh-approval-workspace/index.js:186-204`.
- **Do not `ctx.get('webServer')` in `apply` unless `webServer` is in the top-level `inject`** — otherwise it is
  `undefined` and routes silently 404 (`dsh-notify-030/index.js:204-258` documents the failure; it uses
  `ctx.inject(['webServer'], webCtx => …)` because it intentionally omits `webServer` from top-level inject). For this
  plugin just put `'webServer'` in `export const inject`.
- **The model-fallback notice can ride the same channel**: add `notices: [{id, level, text, model}]` to the pending
  response (or a separate `GET /ui/state?sessionId=`), have the client show it in the open panel / a small toast. No
  second transport is needed. Ack by id.
- Client sees the request only while a page is open; a request generated when no page is open stays queued up to the
  TTL (60 s in sketch) and opens the next page that polls within TTL. For "always open", the host tool also emits the
  normal tool result; the panel is a view, not the source of truth.

### Alternatives (evaluated)

- **SSE** — `dsh-notify` proves it: `GET /plugins/dsh-notify/events` → `text/event-stream`,
  `X-Accel-Buffering: no`, `: ping` every 25 s, cleanup on `req/res` close (`index.js:336-380`), client `EventSource`
  + reconnect (`client.js:603-648`). Works, gives instant push, but adds a long-lived connection, relay/nginx buffering
  concerns, and reconnect/dedupe logic. Not needed for a ~1 s auto-open budget. Choose it only if sub-second latency
  or high event rates matter.
- **`ctx.remote` / projection / forwarded events** — `dsh-api-remotes` mounts a fixed set of generated `/remote`
  contributions (`src/client/index.ts:4-41`), and its README (line 77) says: "The capability set is fixed by explicit
  build-time value imports; the Client does not discover the Host's active Services or Remote definitions at
  runtime." A third-party plain-JS plugin cannot register a new namespace without being in that assembly.
  Session projections (`ctx.sessionProjections`) are the framework way to derive **session data** from the log, but
  are for session-scoped state, not for "host wants the UI to open a panel now"; adding plugin records to the session
  log for UI signalling is explicitly discouraged (`references/practices.md:21`). Don't use them here.

## 5. Tab body: props, sessionId, theme, icons, no remount/state loss

- `useTabInfo()` → `SidebarRightTabInfo` (`contract/slots.ts:170-194`):
  - `sidebar: {expanded, fullscreen}`
  - `panel: {id: PaneId, isFloating: boolean}`
  - `tab: TabRecord & {visible, navigation: {address, params, revision, openMode, …}, signal: AbortSignal, actions: {openTab, openResource, close, bindCommands}, refreshShortcut?}`
  - `tab.visible` is true only for the foreground session and (docked) expanded+selected; floats stay visible when
    collapsed. `tab.signal` aborts only when the record disappears or the plugin unloads — not on hide/session switch.
  - `tab.navigation.params` carries `openTab`'s `params`. Use it for `requestId`/`itemId`; don't rely on URL.
- Standard props also include `sessionId` (confirmed by inspect `standardProps` and used by
  `dsh-client-ui-sidebar-files/src/client/FilesBody.tsx:41-46`). The root-scoped `sidebar.footer.action` button receives
  no `sessionId`.
- **Avoid remount/state loss:**
  - `keepMounted: true` in the type definition (like `dsh-memj`) — otherwise switching tab/session unmounts the body
    unless the type declares it (README 125; `contract/slots.ts:87`).
  - Stable component identity; do not pass a `key` that changes per render. `dsh-memj` deliberately keys its iframe
    by `sessionId` only because the iframe page is bound to one session — don't copy that if the body is per-session
    already (the slot instance is session-scoped; each Session's `rightbar.session` subtree has its own slot instance,
    `src/client/index.ts:250-272`).
  - Session-scoped store seats (`store: defineStore(...)`, `useStore`) or a host-persisted draft keyed by
    `sessionId`; HMR code rebuild replaces the plugin with fresh component state (HMR README 36) — editor drafts should
    be persisted to host state on change/debounce so a rebuild/refresh does not lose them.
  - Docked body is unmounted when switched to another tab unless `keepMounted` (README 125) — same remedy.
- **Styles:** render a `<style>` element inside the component root (as `dsh-approval-workspace/client.js:566-567`
  does) so it unmounts with the body; or install in `ctx.effect` and remove on dispose. Use theme tokens only
  (inspect `Theme.listTokens`, 2026-12-28): `--dsw-alias-bg-base`, `--dsw-alias-bg-layer-1`, `--dsw-alias-bg-layer-2`,
  `--dsw-alias-bg-overlay`, `--dsw-alias-border-l1`, `--dsw-alias-border-l2`, `--dsw-alias-brand-primary`,
  `--dsw-alias-label-primary`, `--dsw-alias-label-secondary`, `--dsw-alias-state-error-primary`,
  `--dsw-alias-state-idle-primary`, `--dsw-alias-state-success-primary`, `--dsw-alias-state-warn-primary`,
  `--dsw-specific-sidebar-fill`. Provide fallbacks in `var(--token, fallback)`; literal colors only for artwork.
  `useTheme()` / `useMobile()` are standard props if you need palette/responsive decisions; CSS prefers
  `@media`/container width. The panel takes the conversation's ground colour; no per-panel header row (README 52, 61).
  So our page renders its own toolbar inside the body.
- **Icons:** guide `icon` is a React component (`ComponentType<IconProps>`); write your own inline SVG function
  component in client.js (e.g. `function TeamIcon(){ return h('svg',{width:16,height:16,viewBox:'0 0 24 24',
  fill:'none',stroke:'currentColor',strokeWidth:1.6}, …) }`). `dsh-memj` hand-draws its sidebar icon
  (`index.tsx:450-509`). Unicode glyphs are also acceptable; avoid requiring `dsh-client-ui-primitives`.
  For guide entries the icon is optional (cube placeholder otherwise).
- `tab.actions.bindCommands({ refresh })` + effect cleanup is how you make the pane's refresh command work
  (`FilesBody.tsx:52-55`); optional.

## 6. Models available in the current profile

### Host service (verified via `cordis_inspect` Host `Service.listService({service:'llm'})` and `dsh-llm/src`)

| call | returns | notes |
|---|---|---|
| `ctx.llm.listProviders()` | `LlmProviderInfo[]` = `{id, name}[]` | sync; only **registered adapter** routes, in registration order. `@Remote`-decorated (`src/index.ts:472`). |
| `ctx.llm.listModels(provider)` | `Promise<LlmModelInfo[]>` = `{provider, id, name, description?, inputModalities?, badge?}[]` | async; adapter-preferred order; throws for unregistered provider. **Not** `@Remote`. |
| `ctx.llm.isModelInCatalog(provider, model)` | `Promise<boolean>` | GUI selection/submission requires catalog membership; core routing does not. |
| `ctx.llm.resolveModelInfo(provider, model, signal?)` | `Promise<LlmResolvedModelInfo>` | adds `context:{contextWindow}`, `defaultMaxTokens`, `reasoning:{efforts:[{id,name,description?}], defaultEffort?}`, `systemPromptUpdate`, `toolUpdate`. **Not** `@Remote`. |
| `ctx.llm.listConfigurableProviders()` | `LlmConfigurableProvider[]` | declared (incl. dormant) routes; `@Remote`. Use if the selector should show providers that can be activated. |

`LlmModelBadge` = `{text: string | {en:string,[locale]:string}, tone:'neutral'|'info'|'success'|'warning'}`; do not
send `resolveModelInfo` output that omits badge to the selector as the sole list.

**Recommended host route** (same auth story as §4):

```js
export const inject = ['webServer', 'llm']
// GET /plugins/dsh-team-orchestrator/models
const groups = []
for (const p of ctx.llm.listProviders()) {
  let models = [], error = null
  try { models = await ctx.llm.listModels(p.id) } catch (e) { error = String(e?.message ?? e) }
  groups.push({ id: p.id, name: p.name, models: models.map(m => ({ id: m.id, name: m.name, description: m.description ?? null, badge: m.badge ?? null })), error })
}
sendJson(res, 200, { groups })
// optional: GET /models/resolve?provider=&model= → ctx.llm.resolveModelInfo(provider, model)
```

- `listProviders()` only reports **registered adapters**. A provider that exists in the profile but is dormant
  (configurable, not activated) is absent from the selector; that is also what the native picker's catalog
  reflects. If you must show dormant ones, call `listConfigurableProviders()` and label them separately.
- Client fetch: `fetch('/plugins/dsh-team-orchestrator/models', {cache:'no-store', credentials:'same-origin'})`,
  re-fetch on open and on a manual refresh button. The host's catalog can change (`llm/models-updated` event on the
  host); for v1 re-fetching when the panel opens/refresh is enough.

### Client-side alternatives and why not first choice

- `ctx.modelDirectories` — provided by `dsh-client-ui-model-selection` (a Cordis `Service`:
  `super(ctx,'modelDirectories')`, `src/client/service.ts:31-42`):
  - `catalogState`: `ObservableSnapshot<ModelCatalogState>` where `ModelCatalogState = {value: ModelCatalog|null,
    status:'idle'|'loading'|'ready'|'error', error:string|null}` (`catalog.ts:9-13`)
  - `readCatalog(): Promise<ModelCatalogState>`, `refreshCatalog(): Promise<void>`,
    `pickerGroups(groups)` for localized provider order/labels/reasoning, `directoryFor(sessionId)` for per-session
    selection directories.
  - Reading the vendor source is supported by `dsh-client-ui-settings-models/src/client/store.ts:264,303` and the
    model-selection README lines 84-86. This is the only way to get **exact per-model reasoning efforts** without a
    host route.
  - **Caveat:** in the live inspect catalog on 2026-12-28 `modelDirectories` was **not** listed (the catalog listed
    only `layout, locale, sessions, slots, std:timer, theme, uiWorkspace, workspaces`), so we could not prove it is
    active in this desktop profile; and `ModelCatalogState.value`'s `ModelCatalog`/`ModelProviderGroup` shape is
    defined in `@deepseek-ai/dsh-api-settings-controller/types`, which we did not read. If you use it, inject it
    optionally: `ctx.inject(['modelDirectories'], scope => { scope.modelDirectories.catalogState.subscribe(...) })`
    and fall back to the host route when absent.
- `ctx.remote.llm` — `dsh-api-remotes` mounts `llmRemote` (`dsh-api-remotes/src/client/index.ts:16`), so
  `ctx.remote.llm.listProviders()` is likely callable (only `listProviders` carries `@Remote` in `dsh-llm/src/index.ts:472`;
  `listModels`/`resolveModelInfo` do not). We did **not** verify the client-side return wrapper (`RemoteResult` vs
  direct value) or that `remote` is reachable from a third-party plugin without build-time type imports. Don't base v1
  on it.

## 7. Recommended minimal file set for our plugin

```
dsh-team-orchestrator/
  package.json            # name, type:module, engines.dsh, exports .,./client,./package.json; dsh.bundle + dsh.client
  cordis.patch.yml        # - insert: [{ id: team-orchestrator, name: dsh-team-orchestrator }]
  index.js                # host: name, inject ['webServer','llm', …], apply(ctx): routes + tool/command wiring
  client.js               # browser: window.__ModuleLoader__.load({id, factory(require){ return {inject, apply} }})
  icon.svg                # optional plugin artwork (manifest / plugins page); not used by the sidebar guide unless imported
  locale/zh.json, locale/en.json   # optional, only if host-side display metadata/localized plugin page is added
  README.md
```

`package.json` (0.4.0-rc.1, plain JS):

```json
{
  "name": "dsh-team-orchestrator",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": { "node": "^24.22.3 || >=26.13.1", "dsh": "^0.4.0-rc.1" },
  "main": "index.js",
  "exports": {
    ".": "./index.js",
    "./client": "./client.js",
    "./package.json": "./package.json"
  },
  "files": ["index.js", "client.js", "cordis.patch.yml", "locale", "icon.svg", "README.md"],
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": {
      "platform": "web",
      "inject": [
        "@deepseek-ai/dsh-client-ui-slots",
        "@deepseek-ai/dsh-client-ui-renderer",
        "@deepseek-ai/dsh-client-ui-sidebar-right"
      ]
    }
  },
  "license": "MIT"
}
```

`cordis.patch.yml`:

```yaml
- insert:
    - id: team-orchestrator
      name: dsh-team-orchestrator
```

- `dsh.bundle.patch` is **required** by `dsh-app-boot` when the package is in `dsh.profile.bundles`
  (`$PKG/dsh-app-boot/src/profile.ts:786` throws "declares no dsh.bundle"). The host entry is also what makes
  `dsh-client-modules` find and serve `/plugins/<pkg>/client.js` (client-modules README 34, 119; notify comment 6-16).
  `id` is the loader row identity, `name` is the Node package name; they may differ.
- `dsh.client.inject` lists **package names** only for activation ordering ("only order activation and stay allowed",
  `practices.md:36`); service short names go in the returned `inject`. Including `sidebar-right`/`slots`/`renderer` is
  safe because they ship with base; if you also use `modelDirectories`, add
  `@deepseek-ai/dsh-client-ui-model-selection`.
- **Discrepancy noticed:** the working `dsh-approval-workspace/package.json` in the workspace currently has **no**
  `dsh.bundle` field at all, yet appears in the desktop profile's `dsh.profile.bundles`. Either that copy was edited
  after the last Host boot or the installed copy differs — do not copy the omission; include `dsh.bundle.patch` as
  above (it matches loader source and dsh-notify / dsh-workspace-auto-030).
- `exports["./client"]` must exist and resolve to a real built file; the browser module id is the **package name**
  (`dsh-client-modules` README 43).

## 8. Pitfalls specific to 0.4.0-rc.1

1. **`sidebarRight` / `sidebarRightTabs` are invisible to `cordis_inspect` Service catalog.** They are provided by
   `ctx.reflect.provide` in `ui-sidebar-right/src/client/index.ts:187-188`, not registered as `Service` subclasses. Do
   not conclude they are absent; feature-detect with `ctx.inject([...], cb)` (as dsh-memj does) and read the owning
   source. Same for the `slots`/`renderer` split: `ctx.slots` is declared by ui-renderer's module augmentation.
2. **Slot key = definition `id`, not `kind`, not the package name.** The body is dispatched with the `id` of the type in
   force for `tab.kind`; a missing key renders the owner's "nothing can view this" notice. Id must be unique across
   all registrations; duplicate throws. `openTab(kind)` uses the `kind`.
3. **`openTab` throws without an on-screen Session / adopted store.** There is no built-in "queue until session is
   ready". Catch and retry; or use `openTabIn(sessionId, …)` when you have an adopted session. Never call `openTab`
   at module top level or before `ctx.inject` fires.
4. **`ctx.inject` callback may never run** if a service is missing (old DSH, browser-only profile) — silently. Keep
   non-sidebar parts (if any) outside that callback; for this plugin everything is sidebar-only, so that's acceptable,
   but log a warning if you need diagnosability.
5. **HMR/re-registration:** tab-type registration inside `scope.effect` is disposed on HMR/unload before re-apply; never
   call `register` twice or hold module-level state that survives reload. HMR code rebuilds **remount the plugin with
   fresh state** (HMR README 36) — persist drafts to host. Enabling/disabling an ordinary plugin is live over the HMR
   transport (`dsh-client-hmr` README 12; `dsh-client-modules` README 47); the open page applies the new graph without
   reload *while the Host serves the boot release*. A page that booted against another release refuses graphs until
   reload (`dsh-client-modules` README 59). After editing a locally deployed `lib/client.js`, a hard refresh
   (Ctrl+Shift+R) clears the bundle cache; a Host restart with the same release reconnects and re-applies the graph.
   The "works without a page refresh once installed" goal depends on the profile/Host accepting the bundle and the HMR
   stream being up; if installed by editing profile files + restarting the Host, the existing page should pick up the
   new entry on reconnect — verify this on the real desktop app, and fall back to telling the user to refresh if the
   Plugins page reports a sync failure.
6. **`/plugins` fetch works from the page** (same-origin relative URL), proven by three installed examples
   (approval-workspace GET/POST, memj GET `/plugins/dsh-memj/api/*`, workspace-auto POST create-dir). The `client.js`
   200 response alone only proves module registration, not that your route is registered — probe your own GET route
   separately. `webServer` doesn't filter methods or auth per method: check `req.method` yourself.
7. **`prefix` route + POST = 405**; use `kind: 'exact'` for API endpoints.
8. **Don't read another plugin's DOM/styles/classes** to position or style (practices.md:34-38); use the slot that
   allocates space (`sidebar.right.pane.tab` for the page). Don't append to `document.body` or replace the app root.
9. **No header row in the right panel** (README 52): the tab strip is the top edge; render your own toolbar inside the
   body and leave room for the strip's controls.
10. **Guide default page depends on the number of guide entries** (README 140): with one entry opening it goes straight
    to that page; with zero/multiple it opens the guide. Our `guide` entry is what shows in a fresh pane; auto-open
    still uses `openTab(kind)` explicitly.
11. **Keep `ctx.effect` cleanup** for interval/listeners/fetch AbortController; HMR re-applies and leaks otherwise
    (dsh-notify's comments document the leak class; `notify client.js:1043-1049`).
12. **Don't use an iframe to host the page** (practices.md:34): iframe documents lose theme tokens/light-dark/locale.
    Build the React component in the slot. (`dsh-memj` uses an iframe only because it embeds a pre-existing full page.)

## 9. Unverified / open questions

- Live behaviour of our own tab type was **not** exercised (no install/modify allowed). The registration pattern is
  copied from `dsh-memj` which is active in this desktop profile (inspect showed key `dsh-memj/panel` occupying
  `sidebar.right.pane.tab`), and from the shipped `files`/`terminal` plugins.
- Whether the open desktop page will receive a *newly installed* plugin's client module purely via HMR reconnection
  without a manual refresh: HMR README and client-modules README say yes for ordinary plugin enable/disable and graph
  updates within the same release; we did not observe the install path live. Budget a "refresh once if not loaded"
  fallback.
- Exact shape of `ctx.remote.llm.listProviders()` return (`RemoteResult` vs value) and whether `ctx.modelDirectories`
  is active in this profile — avoided by using a host `/models` route.
- Whether `dsh.client.inject` including `@deepseek-ai/dsh-client-ui-sidebar-right` is strictly necessary: sidebar-right
  is a shipped base package and likely loads before our plugin regardless; including it is harmless ordering.
- `Card`/`Button` visual primitives: we deliberately don't import `dsh-client-ui-primitives`; copy minimal CSS
  patterns/tokens (or ask the lead whether a later revision may vendor a couple of control styles).

## 10. References (installed, read-only)

Base: `%USERPROFILE%\AppData\Local\Programs\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\`

- `dsh-client-ui-sidebar-right/README.md` — 82-92 (two-stage seats), 94-118 (`ctx.sidebarRight`), 125-129 (Tab
  domain), 131-142 (guide), 164-170 (limitations)
- `dsh-client-ui-sidebar-right/src/client/tab-registry.ts` — 42-63 (guide entry), 74-119 (definition), 233-261 (`register`)
- `dsh-client-ui-sidebar-right/src/client/contract/slots.ts` — 43-48 (`sidebar.right.pane.tab`), 170-194 (`SidebarRightTabInfo`), 196-205 (`SidebarRightTabInjected`)
- `dsh-client-ui-sidebar-right/src/client/service.ts` — 160-216 (options), 241/340 (`mounted`), 471-501 (`openTab`/`openTabIn`), 610-672 (place/page), 825-843 (`openTabFromTarget`), 986-1024 (`require` / no session)
- `dsh-client-ui-sidebar-right/src/client/index.ts` — 74 (`inject`), 115-121 (`uiSession.adapter.current` → `mounted`), 187-188 (`provide`), 236-317 (seats and guide type)
- `dsh-client-ui-sidebar-right/src/client/tab-info.ts` — 29-55 (`useTabInfo` factory)
- `dsh-client-ui-sidebar-files/src/client/index.ts` — 80, 178-200 (shipped registration); `.../FilesBody.tsx:28-46, 52-55`
- `dsh-client-ui-sidebar-terminal/src/client/index.ts` — 72-98 (shipped type + body + title)
- `dsh-client-modules/README.md` — 34 (declaring `dsh.client`), 43 (what loads), 47 (live composition), 59 (release match), 85-92, 119
- `dsh-client-hmr/README.md` — 12, 28-36
- `dsh-host-webserver/README.md` — 63-67 (register, exact/prefix, auth `required` default, handlers), 81 (failure)
- `dsh-client-ui-slots/README.md` — 28-50 (kinds, five framework prop shares, store seats, declaration discipline)
- `dsh-client-ui-model-selection/README.md` — 84-86; `src/client/service.ts` 31-79; `src/client/catalog.ts` 9-13, 46-101, 114-128
- `dsh-llm/README.md` — 28, 62, 93; `src/index.ts` — 472-475 (`@Remote listProviders`), 708-739 (`listModels`), 749-768 (`isModelInCatalog`/`resolveModelInfo`); live inspect Host `Service.listService('llm')`
- `dsh-api-remotes/README.md` — 30-36, 77 (fixed capability set); `src/client/index.ts` — 4-41 (mounted namespaces incl. `llmRemote`)
- `dsh-app-boot/src/profile.ts` — 786 (bundle must declare `dsh.bundle`)
- `references/practices.md` / `references/ui-plugin.md` (dsh-doc skill) — 21, 26, 34-38 / 1-13

Workspace examples (read-only):
- `D:\dsh_workplace\2026-08-21\dsh-approval-workspace\client.js` — 11-20 (`__ModuleLoader__.load`), 336/392 (same-origin fetch), 620-636 (`inject:['slots','locale']`, `ctx.slots.inject`, `ctx.locale.register`); `index.js` — 31-32, 352-505 (host routes, `inject`, `ctx.effect`, exact routes, JSON helpers)
- `D:\dsh_workplace\2026-08-21\dsh-notify-030\client.js` — 33-63, 603-648, 980-1049; `index.js` — 204-258, 336-380
- `D:\dsh_workplace\2026-08-21\dsh-workspace-auto-030\src\client\index.tsx` — 196-205 (slot registration), 214-227 (host fetch)
- `D:\dsh-standalone-0.1.5-rc.2\workplaces\2026-09-28_20-21-31-362\adapt-memj-030\src\client\index.tsx` — 86-88, 173-237 (live right-sidebar page in this desktop profile), 279-311 (root-scope current session), 663-718 (non-component open)
