# Environment Detection

`getEnvironment()` returns exactly ONE of three mutually-exclusive, exhaustive values:

```javascript
omega.getEnvironment()    // 'development' | 'testing' | 'production'

omega.isDevelopment()     // true ONLY in development
omega.isTesting()         // true ONLY in testing
omega.isProduction()      // true ONLY in production
```

**ONE input, and no default** ([#817](https://github.com/omegajs-dev/omega/issues/817)). `getEnvironment()` is `@omega.js/config`'s [environment.js](../../packages/config/src/environment.js), the module @omega.js/desktop, @omega.js/extension, @omega.js/web and @omega.js/client all answer from. It reads the `OMEGA_ENVIRONMENT` variable and nothing else, and a process whose lane never named one **throws**, naming the variable. `initialize()` sets it ONCE, right after the `.env` cascade loads, from `envEnvironment()`, the AMBIENT answer, whose rules are below. Nothing re-sniffs a raw signal at read time. The variable is read and set on the instance's own env object, `initialize({ env })`, `process.env` by default ([index.md](index.md#the-env-object)). The three `is*()` checks **derive** from it live on every call, so they can never disagree with `getEnvironment()`.

**`ctx` forwards to the instance.** Every handler receives a `ctx`, so the same methods are exposed there and return identical results; call whichever is in scope:

```javascript
ctx.getEnvironment()  // === omega.getEnvironment(), a thin forward
ctx.isTesting()       // === omega.isTesting()
```

(A `Context` is always built with the instance, `ctx.omega`. The `ctx.meta.environment` field is still populated for code that reads it, but the `is*()` checks no longer depend on that snapshot.)

**The three checks are mutually exclusive**: exactly one is true. `isDevelopment()` is **false** during testing, and `isProduction()` is a real positive check (it is NOT `!isDevelopment()`).

## Available helpers

| Helper | Returns |
|---|---|
| `getEnvironment()` | `'development' \| 'testing' \| 'production'`: the one reader of the one input; throws when it is absent. |
| `isDevelopment()` | `true` ONLY in development (an explicit `ENVIRONMENT=development`, or a `FUNCTIONS_EMULATOR` process no lane named an environment for), and NOT testing: the emulator `omega` starts is a testing run. Derives from `getEnvironment()`. |
| `isTesting()` | `true` ONLY in testing. Derives from `getEnvironment()`. |
| `isProduction()` | `true` ONLY in production (deployed Cloud Functions). A **real positive check** — NOT `!isDevelopment()`. |

## Gating side effects — use the INTENTIONAL check

Because there are three environments, never gate a side effect on a two-value assumption. State what you mean:

```javascript
// Production-only (skip real emails/analytics/Sentry/webhooks in dev AND testing):
if (isProduction())  { /* do the real thing */ }
if (!isProduction()) { /* skip / use the safe local behavior */ }

// Local-or-test (anything that should run in BOTH dev and testing):
if (isDevelopment() || isTesting()) { /* localhost URL, console logging, etc. */ }
```

**Avoid** `if (!isDevelopment())` or `if (env !== 'development')` to gate production behavior — those wrongly include `testing` as production and leak real side effects (emails, analytics, Sentry) during test runs. This is the bug class that motivated the 3-value model.

- A website's posts and files go by `isProduction()`: only a deployed backend reads and writes them on GitHub, and every other one [on this computer](admin-post-route.md#on-your-own-computer). A check for `testing` alone would let `omega serve` write to the real repo.

## URL helpers

```javascript
omega.getApiUrl()  // this brand's API URL, the SSOT for calling the @omega.js/backend API
```

**`omega.getApiUrl()` is the one and only way to get the API URL.** It resolves to the **local** hosting emulator (`http://localhost:5002`) in development OR testing, and to production otherwise: `apiAddress(brand.url, project.projectId)` from `@omega.js/config`, `https://api.{domain}` on an owned host and the project's `omega_api` functions url (`https://us-central1-{projectId}.cloudfunctions.net/omega_api`) on a default Pages host ([docs/shared/config.md](../shared/config.md)). Always call `getApiUrl()` directly; do NOT read the cached `omega.project.apiUrl` property (it's a boot-time snapshot kept only for internal env-var export; the getter is the SSOT and always fresh). Build full endpoints by appending the path: `` `${omega.getApiUrl()}/omega/admin/posts` ``.

Resolving local in test mode is required because tests hit the local emulator: without it, internal @omega.js/backend→@omega.js/backend calls (and tests calling `getApiUrl()`) would leak to the live production server. `getApiUrl()` and `getWebsiteUrl()` take one argument, `environment`, an environment's name: pass it (`getApiUrl('production')`) only to force a specific environment regardless of the current one. That is rarely needed, and mainly used by tests to pin a specific environment's mapping.

**Local scheme follows the https stack:** when this process runs behind the mkcert TLS proxy (`omega serve` / `omega emulator` set `OMEGA_HTTPS_PORT`), the local URLs carry `https` — `getApiUrl()` → `https://localhost:5002`, and `getWebsiteUrl()` follows the same signal for the website dev server (`https://localhost:4000`), since one mkcert install drives web and backend dev alike. Without the proxy (`--no-https` / no mkcert) both stay plain `http`. A **test run** is the one place that never inherits `OMEGA_HTTPS_PORT`: a suite holds no mkcert CA, so `omega test` hands the runner and every suite process hosting's internal plain-http port, and every in-process getter answers `http://localhost:<hosting>` ([docs/backend/test-framework.md](test-framework.md#the-stack-a-suite-resolves)).

**Exception, parent helpers stay live:** `omega.getParentApiUrl()` / `getParentUrl()` ALWAYS return the live production URL, even in dev/test. The parent @omega.js/backend is a real remote server with no localhost equivalent, so cross-brand parent calls are never redirected to localhost.

- **The address of a request itself** is `ctx.request.url`. On a local run it shows the host the caller used, such as `127.0.0.1`.

### Never a function's raw address

- A function also has an address of its own at Google, and a call to it goes around Cloudflare, with its firewall, its limits and its logs. No code of a brand calls one.
- **A deployed backend that holds the brand's edge key answers nobody there**: neither at a function's own address, `cloudfunctions.net` or `.run.app`, nor at the two of its hosting site, `<project>.web.app` and `<project>.firebaseapp.com`. `api.<domain>` is its one address ([the rule and its answer](routes.md#the-api-answers-at-one-address)).
- **This brand's own backend**: `omega.request('/route')`, or `omega.getApiUrl()` on the backend.
- **Another brand**: its own address, `https://api.<its domain>`.
- **An outside service**: its address stands in the `.env`, and the code reads it from there.
- **Every `omega dev`, `build`, `test` and `deploy` of a target names each place that still has one**, by file and line, with the right ways under them. It warns and stops nothing. It reads the target's `src/` and `hooks/`, and neither a test nor a comment counts.
- It looks at scripts, `.html` and `.liquid` files. A page written in Markdown and a theme or company folder at the brand's root are not read.
- A brand on a `github.io` address has no Cloudflare in front, so there `getApiUrl()` answers the function's own address. The code calls it as every brand does.
- An agent's write that adds one is refused at once, by [the plugin's address hook](../../agent-plugins/claude/README.md#the-address-hook).

## Where they live

Source: `@omega.js/config`'s [environment.js](../../packages/config/src/environment.js) for the four environment calls, which the `Omega` class calls in [src/omega/index.js](../../packages/backend/src/omega/index.js) beside the URL helpers. The env reader re-exports the same function as `env.getEnvironment()` for the provider libraries, which hold no instance handle. The `ctx` exposes the same methods and forwards each to its instance (`ctx.isTesting()` → `omega.isTesting()`), so request handlers can call whichever object is in scope.

## How detection works

`getEnvironment()` reads ONE input, `OMEGA_ENVIRONMENT` in the instance's env, and throws
when it is absent ([#817](https://github.com/omegajs-dev/omega/issues/817)).
@omega.js/backend is the target whose deployed runtime legitimately arrives with
no lane above it, so `initialize()` resolves that input ONCE, from
`@omega.js/config`'s `envEnvironment()`: the AMBIENT answer, in this order:

1. **Already named**: an `OMEGA_ENVIRONMENT` the lane set stands. This is the ONE way a run is a test run: `omega test` and the emulator write `OMEGA_ENVIRONMENT=testing` into the child they spawn, and nothing else marks one.
2. **Production** — `ENVIRONMENT` is `production` in the instance's env.
3. **Development** — `ENVIRONMENT` is `development` there, or `FUNCTIONS_EMULATOR` is set, or `TERM_PROGRAM` is `Apple_Terminal` / `vscode` (running locally).
4. **Else**: production. A deployed Cloud Function has no `FUNCTIONS_EMULATOR` and often no `ENVIRONMENT`, so "no signal" IS the normal production state.

A deploy that named its own environment already set `OMEGA_ENVIRONMENT`, and the
boot leaves it exactly as it is. `envEnvironment()` is the PRODUCER of the input,
never a second reader of it, and it honors an already-set value first so the two
can never disagree over one env object. The whole table of who names what across
the frameworks lives in [docs/shared/config.md](../shared/config.md).

## Adding a new helper

If you need a new environment-derived helper, add it next to the others on the `Omega` class in [src/omega/index.js](../../packages/backend/src/omega/index.js), and forward it from `Context` if handlers need it. Don't read `process.env` ad-hoc elsewhere: derive from `getEnvironment()` so there is one source of truth and no chance of drift.

## Why this matters

**One signal, used everywhere.** The test lane sets `OMEGA_ENVIRONMENT=testing`; every piece of code that calls `isTesting()` (framework or consumer) then sees `true`, with no per-module env var to invent.

**Sub-modules check the same signal.** When framework code (an analytics flush, a webhook fan-out) needs to skip side effects in tests, it checks `isTesting()` — the same answer the consumer's own code gets. No drift.

**`is*()` can never disagree with `getEnvironment()`.** Because the checks derive from the single resolver instead of reading raw signals, there is exactly one definition of "what environment is this," and a wrong-but-confident gate (leaking real emails during a test run) is structurally impossible. Since #817 that holds ACROSS frameworks too: the resolver is one shared module, so no two OMEGA targets can answer differently from the same inputs.

## See also

- [test-framework.md](test-framework.md): `OMEGA_ENVIRONMENT=testing` is set automatically by the test lane; `TEST_EXTENDED_MODE` gates real external APIs.
