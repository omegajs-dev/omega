# Monitoring — the one error-reporting contract

`@omega.js/monitoring` is the ONE home of error-reporting policy across every OMEGA target
([#380](https://github.com/omegajs-dev/omega/issues/380)). Private workspace package, CJS,
vendored into the frameworks at prepare time — the same deal `@omega.js/analytics` gets.

Before it, three surfaces each carried their own copy of "should we report, what release is this,
what may we send": @omega.js/client's `modules/sentry.js`, @omega.js/backend's hand-rolled
`Sentry.init`, and @omega.js/desktop's `lib/sentry/` split. They disagreed — on the release format,
on whether an email rides, on whether a dev build reports. Now they share one core and each host
supplies only what it alone can know.

## The doctrine (Ian, 2026-08-20)

- **Server and framework errors ALWAYS report.** Backend routes, cron, event triggers, desktop main,
  extension background: our code, our fault, no filter.
- **Client-side, only OUR framework code reports.** A web page shares its global with user-land
  scripts, ad and chat widgets, and whatever browser extension a visitor installed. None of it is
  ours to answer for, so a browser event reports only when an `@omega.js` bundle is on its stack.
- **Capture lives at SEAMS**, never in scattered try/catch: process hooks, the route error handler
  (`ctx.report()`), the event-trigger catch, the SDK's own global handlers.
- **PII is scrubbed by default.** The uid rides (it is the join key to the account); the email is
  OFF unless a config explicitly opts in.
- **Everything is OFF when the DSN is unset** — and when it is off, the SDK is never `require()`d
  or imported at all.

## Config

One block, `monitoring`, in omega.json5, with the monitor named as a KEY under `providers`
([#425](https://github.com/omegajs-dev/omega/issues/425) — the same shape every role uses). DSN
presence IS the enable signal at runtime — there is no separate runtime `enabled` flag (the same
convention every other role section follows: a block's credentials are its switch); the role-level
`enabled: false` is the manager's skip switch for the provisioning service. Per-surface DSNs are
`targets.<name>.monitoring.providers.sentry.dsn` overrides.

```jsonc
monitoring: {
  enabled: true,                  // role-level, optional — false skips the monitoring service
  providers: {
    sentry: {                     // presence picks the monitor; no entry = none chosen
      org:              'acme',   // provisioning only (the manager's monitoring service writes it)
      dsn:              'https://…@o1.ingest.sentry.io/1',
      environment:      null,     // null = the host's gate names it ('production' / 'development')
      sampleRate:       1,        // error events kept, 0..1 — the sampling knob
      tracesSampleRate: 0.1,
      replaysSessionSampleRate: 0,  // browser only — session replay is opt-IN (0 = off, and off is the default)
      replaysOnErrorSampleRate: 0,  // browser only — replay of an ERRORING session; either rate above 0 loads the integration
      scrubEmail:       true,     // set false to opt IN to sending emails
      attachScreenshot: false,    // desktop only
      bundlePatterns:   ['/assets/js/'],  // browser only — the URLs that identify our bundles
    },
  },
}
```

Full schema: [config.md](config.md).

## The entries

| Entry | Who requires it | What it does |
|---|---|---|
| `./core` | everything | Pure policy: config resolution, release tag, user scrub, the bundle filter. No `process`, no SDK, no DOM — it is safe inside a page bundle. |
| `./env` | Node/Electron hosts | The `process.env` half of core's gate seam: the four switches below. |
| `./node` | `@omega.js/backend` | Boots `@sentry/node` and hands the module back (or `null`). `privateHeaders` names the request headers no report may hold ([What a backend's report leaves out](#what-a-backends-report-leaves-out)). |
| `./browser` | `@omega.js/client`, `@omega.js/web`'s head | The page half of core's gate seam (`readGates`, [The switches](#the-switches)), the `@sentry/browser` init options (integrations plus the ONE `beforeSend` that decides what leaves a page), and the early-error buffer ([When Sentry starts](#when-sentry-starts)). |
| `./main` `./renderer` `./preload` | `@omega.js/desktop` | The `@sentry/electron` per-context wrappers. |
| `.` | `@omega.js/desktop` | The Electron context delegator: `process.type === 'renderer'` picks the renderer module, anything else the main one. |

Core is pure ON PURPOSE. The browser bundle imports it, so an env read there would be a
ReferenceError on a live page — every environment signal is passed IN as a gate, and `env.js` is
where the reads live for hosts that have a process. A package test pins this.

### What a backend's report leaves out

- **No error report and no trace of a backend holds a credential, a cookie or a visitor's address.**
- The headers named in `privateHeaders` are left out whole. With `cookie` among them, so are the cookies the SDK reads apart. The backend names every header of its own that holds one of the three.
- The node entry puts `***` for each IP address in an error's words, in the console lines a report carries and in a trace's data. A version number such as `Chrome/143.0.0.0` stays.

## The switches

In the order they win:

| Env var | Effect |
|---|---|
| `OMEGA_SENTRY_ENABLED=false` | Kill switch. Nothing reports, ever. |
| `OMEGA_ENVIRONMENT=testing` | A test run never pollutes a live project: the gate asks the one environment's `isTesting()`, off the same host as the production default below. A run named `testing` includes the backend emulator runtime that the backend `omega test` lane and `omega dev` both boot (the emulator command sets `OMEGA_ENVIRONMENT: 'testing'` on its child), so functions under the emulator never report, and `OMEGA_SENTRY_FORCE` cannot override it: the kill sits above FORCE. |
| `OMEGA_SENTRY_FORCE=true` | Report from a non-production run (local proving). A process variable, so a Node or Electron host's alone: a page has no force switch. |
| the ONE environment | The default production signal, for a host that passes no runtime one. |

- A page has no process, so it reads none of the env vars above. @omega.js/client asks the same `resolveConfig` before it schedules the SDK, with `./browser`'s `readGates(omega)` as the gates, read off the page's baked `config.environment`.
- A production page is a production run, a testing page is killed with its reason, and a development page is turned down as not a production run ([When Sentry starts](#when-sentry-starts)).
- Web, the desktop renderer and the extension all start Sentry through the client, so all three follow.

The production signal is the host's to supply, and the DEFAULT is the one environment every OMEGA
target answers from ([#817](https://github.com/omegajs-dev/omega/issues/817)):
`@omega.js/config/environment`'s `isProduction()`, read off the host the gates were asked for
(`process.env.OMEGA_ENVIRONMENT` on Node, the host's baked `config.environment` in a browser-ish
context such as a renderer bundle). `OMEGA_BUILD_MODE` used to be that default, which made it a
FIFTH production signal with an opinion of its own: a build-mode run of a development artifact
reported as production, and a packaged production app whose lane did not carry the flag reported as
development. @omega.js/backend still passes its own answer in (`omega.isProduction()`, env-derived
and stable for the life of the process), alongside its own `reportErrorsInDev` option, and a boolean
a host supplies always wins. A context that names no environment at all throws by name, the same way
every other read of the one environment does.

## Release tags

**ONE format on every target (Ian, 2026-08-20): `<brand.id>@<version>`.** A Sentry release is only
comparable across the backend, the desktop app and the browser bundles when all three spell it the
same way, so `core.releaseTag({ id, version })` builds that shape and nothing else — miss either
half and there is NO tag (a bare version is not a second format). `brand.id` is required config, so
a missing id is a config hole, not a supported case.

Each host supplies its own version identity:

| Host | Version source |
|---|---|
| `@omega.js/backend` | the functions package version. The id is `brand.id`, falling back to the project id on a config missing one (which already warns at boot). |
| `@omega.js/desktop` (main + renderer) | `app.getVersion()` — the packaged app version, with `brand.id` read off the resolved config |
| `@omega.js/client` in `@omega.js/extension` | the extension target's package version, baked into the build blob as `config.version` |
| `@omega.js/client` in `@omega.js/web` | the website target's package version, read off the target root's package.json and baked into the page's `OMEGA_BUILD_JSON.config` as `version` |
| `@omega.js/client` in the `@omega.js/desktop` renderer | the desktop target's package version, folded into `OMEGA_BUILD_JSON.config` at bake time (the renderer only ever sees `buildJson.config`) |

The client reads `config.version` and falls back to `config.buildTime`. Every host above bakes a
version now, so the fallback covers only a blob that carries none — a surface embedding the client
by hand. Nothing tags a build stamp by design.

## Where capture happens

| Surface | Seam |
|---|---|
| Backend routes | `ctx.report()`: 5xx captures automatically, 4xx never ([backend guide](../backend/index.md)) |
| Backend event triggers | `omega/events.js`: a handler that throws, or a handler file that will not load, goes through the SAME `report()` door. A deliberate block (an `HttpsError`, or an explicit numeric 4xx code) is the trigger's 4xx and never captures; a string `.code` (`ENOENT`, `messaging/invalid-token`) is a system error, not a block, and reports. |
| Backend payment webhooks | the REFUSAL family's shared seam (`acknowledgeRefusal()` in `events/firestore/payments-webhooks/on-write.js`) captures ONE `warning` per refused event, tagged with the reason and the provider. A refusal is a decision, not a fault, so it never reports as an exception; a processed event reports nothing; and only IDS ride — the refusal stamp's own fields plus the event's ([#550](https://github.com/omegajs-dev/omega/issues/550)). |
| Desktop main | `@sentry/electron/main`'s own `OnUncaughtException` + `onUnhandledRejection` integrations. Desktop's process handlers log to `runtime.log` and are ADDITIVE — never a second capture. |
| Desktop renderer | the SDK's window `error` / `unhandledrejection` handlers |
| Browser (web, extension) | the SDK's global handlers, filtered by `beforeSend` to our bundles; before the SDK loads, the early-error buffer, replayed through the same filter ([When Sentry starts](#when-sentry-starts)) |

**Web stack traces read the public source maps.** Every web bundle ships its `.map` beside it ([devkit's `bundle`](../devkit/index.md)), so Sentry fetches the map from the live site. A packaged extension or desktop app ships none, and nothing uploads maps at build or deploy.

## When Sentry starts

In a browser the SDK never sits on the boot path. With a DSN and a gate that allows the run, @omega.js/client's `initialize()`
installs the early-error buffer and returns without awaiting the SDK; `@sentry/browser` loads once
the page is idle (after the window's `load`, or 10 seconds when `load` never fires, at the next
`requestIdleCallback`, a timer where the browser has none). With Sentry off there is no buffer and
no SDK import.

- **The buffer** has ONE home, `installEarlyErrorBuffer(window)` in `./browser`: it creates
  `window.__OMEGA_EARLY_ERRORS` and pushes every `error` and `unhandledrejection` event into it.
  It is idempotent: a page that already has the array gains no second set of listeners.
- **@omega.js/web's head inlines it** when `monitoring.providers.sentry.dsn` is set, right after
  `build.js`, printed from that function's source (the `earlyErrorBuffer` global in
  `packages/web/src/head-globals.js`), so it also catches errors from before the main script runs.
  The client's own install is then a no-op; on a surface with no inline copy (desktop, the
  extension) the client's install is the buffer.
- **The replay**: when the SDK has initialized, the client hands every buffered entry to
  `Sentry.captureException`, so `beforeSend` and the bundle filter below apply as to any event,
  then stops the buffer's listeners and empties it. From then on the SDK's own handlers capture,
  so each error is captured once. An `omega.sentry.captureException()` call made before the SDK
  loads waits in the same buffer.
- **A failed SDK load** (the import rejects, say) is logged, and the client stops the buffer's
  listeners and empties it for good, so nothing grows on a page that will never report;
  `captureException()` calls after that are logged and dropped.
- **A page the gate turns down** ([The switches](#the-switches)) never imports the SDK: the client logs the gate's reason once through its `sentry` logger and lets go of the buffer the same way, the web head's inline copy included.
- On such a page a capture is logged and sends nothing.

## The browser filter

`core.createBundleFilter(patterns)` checks every stack-frame filename an event carries against the
configured URL fragments. Default: `/assets/js/`, which is where both @omega.js/web and
@omega.js/extension serve every framework bundle (the client runtime included).

An event with **no matching frame is dropped**, and that includes an event with no frames at all — a
cross-origin `Script error.` is exactly the third-party noise this exists to kill. Deliberate
`omega.sentry.captureException(…)` calls are unaffected: they are thrown from page bundles, which
ARE our bundles. The corollary: a deliberate capture must pass an Error CONSTRUCTED in framework
code — hand it a frameless one (a bare cross-browser `fetch` TypeError, say, which some engines
raise with no usable stack) and the filter drops it, by design.

What survives the filter is scrubbed of credential-bearing auth params: `browser.scrubAuthParams()`
strips `?authPrivateKey`, `?authCustomToken` and `?authToken` from every navigation breadcrumb (`data.from`/`data.to`,
which the SDK records around `history.replaceState` — including the strip that removes the key) and
from `event.request.url` (which `httpContext` attaches at capture time). A module constant, not
config: a page never opts its own credentials back into an event ([#661](https://github.com/omegajs-dev/omega/issues/661)).

- An error report takes the page's last console lines along. So a line in a browser follows the rule on people too: a user id, and never an address or a name ([logging.md](logging.md#pii-and-secrets)).

## How the config reaches a browser

The client reads a `sentry: { enabled, config }` namespace on its init blob, and it maps that
namespace from `monitoring.providers.sentry` ITSELF, once, for every framework
([#894](https://github.com/omegajs-dev/omega/issues/894)): each browser surface bakes the
canonical section into `OMEGA_BUILD_JSON.config` and `_canonicalConfiguration()` in
`packages/client/src/index.js` turns a DSN's presence into the switch: no DSN, no reporting.

- Its `{ enabled, config }` replaces any `sentry` block the config holds, in the `client` section or at the top level, so no key of one reaches the SDK.
- The client's own defaults fill what `monitoring.providers.sentry` leaves unsaid.

| Framework | Where the section is baked |
|---|---|
| `@omega.js/web` | the engine's per-build snapshot, written as `<outDir>/build.js` (#743) |
| `@omega.js/extension` | `src/gulp/tasks/bundle.js` (`composeBuildJson`, written as `dist/build.js`) |
| `@omega.js/desktop` | `src/gulp/tasks/bundle.js` (`composeClientBuildJson`, written as `dist/build.js` for the renderer) |

The client's `sentry.config` is the PROVIDER block, flat — nothing role-level ever rides into
`Sentry.init`. Node/Electron hosts pass the whole `monitoring` section instead and core's
`providerOptions()` reaches in for them: one home for the nesting, on the runtime side.
