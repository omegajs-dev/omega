# OMEGA Backend (@omega.js/backend)

> **Note for contributors and Claude:** This file is the guide for `@omega.js/backend` — identity, top-level conventions, and a map to the deep references. It lives in the monorepo's `docs/` tree and is loaded on demand (the omega Claude plugin's hooks inject it by context; the map, `docs/omega.md`, is what every AGENTS.md imports, and only the manager ships the docs). The **meat** (per-subsystem APIs, behavior tables, recipes) lives in the `docs/backend/<topic>.md` files beside this guide. When extending or adding content, write it in the matching `docs/backend/*.md` file and cross-link from here — do NOT inline it. If a topic doesn't have a doc yet, create one.

> **Mirrored structure:** the four framework guides (`docs/web/index.md`, `docs/backend/index.md`, `docs/extension/index.md`, and `docs/desktop/index.md`) mirror each other: shared sections (Supply-Chain Security, Development Workflow, File Conventions, Doc-update parity, etc.) appear in the **same order at the same position** across all four. When adding a section that applies to multiple frameworks, insert it in the same spot in all of them.

## Identity

OMEGA Backend (@omega.js/backend) is a comprehensive framework for building modern Firebase Cloud Functions backends, the backend of the OMEGA family beside @omega.js/web, @omega.js/desktop and @omega.js/extension. Its main export is ONE ready-made instance, `omega`: `omega.initialize(options)` boots it and wires the built-in functions (`omega_api`, the auth and Firestore triggers, the cron schedules), the request pipeline, the `Context` every handler receives, the services (User, Usage, Analytics, Settings, Utilities, Metadata, Storage, Email, AI), payment provider integrations (Stripe / PayPal / Chargebee / Coinbase Commerce), Firestore-trigger pipelines, marketing campaign automation, an MCP server, and a CLI for emulator/deploy/logs/auth/Firestore operations.

**This repository** is the @omega.js/backend library itself. **Consumer projects** are src-first Firebase apps: `require('@omega.js/backend')` in `src/index.js`, with optional `src/routes/`, `src/schemas/`, and `src/hooks/` for custom endpoints; `omega build` stages everything into `dist/` (the tree `firebase.json` points at). Config is loaded via `@omega.js/config` (shared sections top-level, backend settings under `targets.backend`; brand-monorepo hierarchy supported — brand targets carry NO config file of their own).

## Recommended skills

- **`omega:backend`** — the router skill from the omega Claude plugin. The inject hook loads it automatically in any project with `@omega.js/backend` (root or `functions/`, and inside `packages/backend` here); it points back to this guide + `docs/` (the SSOT).
- **`js:patterns`** — JavaScript/Node.js conventions: file structure, JSDoc, defensive coding (`?.` usage), template literals, `package.json` conventions. Auto-loads when creating new `.js` files or touching JS module structure.

## Quick Start

### For Consuming Projects

1. `@omega.js/backend` is the backend target's runtime dependency (onboard declares it in `targets/<name>/package.json`, and the staged `dist/package.json` derives from that manifest); `npm install` at the brand root installs it
2. Run any verb: there is no bootstrap command ([#675](https://github.com/omegajs-dev/omega/issues/675)). Every verb calls `ensureTarget()` first (`src/cli/utils/ensure-target.js`), which scaffolds `.firebaserc`, `firebase.json`, `src/index.js`, `firestore.rules`, `database.rules.json`, brings omega's block in `database.rules.json` to today's version ([Realtime Database rules](#realtime-database-rules-omegas-block)), states the manifest's `license` once when it states none (`UNLICENSED`, npm's word for closed-source commercial code, seeded the same way by all four frameworks and carried into the staged `dist/package.json`; an authored license is never overwritten, [#884](https://github.com/omegajs-dev/omega/issues/884)), syncs the standard `package.json` scripts to the framework's defaults: one `"<verb>": "omega <verb>"` per verb the backend owns, derived from the verb table (`@omega.js/devkit/verb-scripts`, [#985](https://github.com/omegajs-dev/omega/issues/985)), plus `start` (`omega dev`) from the `dev` row, and no declared `projectScripts` (framework-owned keys, rewritten on every run; customize through hook points, not by editing them, [#689](https://github.com/omegajs-dev/omega/issues/689); each spells the verb BARE: `omega serve`, never `npx omega`, since npm already puts `node_modules/.bin` on the path inside a script, [#748](https://github.com/omegajs-dev/omega/issues/748)), plus the defaults tree via the shared devkit engine: CHANGELOG.md, docs/, test/, `.gitignore` (`.gitignore` live-syncs its `Default Values` section, which is COMPLETELY framework-managed: a line the framework retires or rewrites leaves your file on the next run, so anything you own goes under `Custom Values`, [#926](https://github.com/omegajs-dev/omega/issues/926)). A standalone project root also gets devkit's one `AGENTS.md`, the same file a brand root carries ([agent-docs](../shared/agent-docs.md)), and the two Node version files: `.nvmrc` and the manifest's `devEngines` ([config](../shared/config.md)). It is idempotent and silent when nothing changes, and it writes no `.env`: that file is yours (see [The env cascade](#the-env-cascade--678)). `npx omega test --target=<name>` and `npx omega dev --target=<name>` add the target CHECKS on top (config validation, the Firestore index files; local-only, so neither verb reads or writes the live project)
3. `npx omega emulator --target=<name>`: start Firebase emulators (auth/firestore/functions/database/storage). Every boot first reaps the machine's orphaned emulator-family processes left by earlier runs (parent gone, this user, a strict command match: hub, functions worker, functions discovery server, emulator jar, puppeteer chrome) whatever project they named, and logs one line naming what it removed ([#781](https://github.com/omegajs-dev/omega/issues/781)). This is also a **prerequisite of the brand's frontend targets**: the website's dev server auto-connects Auth/Firestore to these emulators with no live-Firebase opt-out, and the brand root's bare `npx omega dev` boots them beside it ([docs/web/index.md](../web/index.md))
4. `serve`: local serve with Stripe webhook forwarding (if `STRIPE_SECRET_KEY` is set). At a brand root `serve` is `omega dev`'s alias, so a brand boots its backend with `npx omega dev --target=<name>`, which runs the target's `start` script: `omega dev`, the backend's dev loop, is the full emulator suite `omega emulator` boots. `omega dev` runs the target checks before it boots, local-only as under `omega test`; `omega emulator` runs none. The peers (`firebase-functions`, `firebase-admin`) the `file:` link left out are no check's job: every verb's scaffold aligns them to the framework's peer range ([Dependency Resolution](#dependency-resolution)), so a fresh brand's first `npm start` installs them. `serve` itself runs in a standalone project
5. `npx omega test --target=<name> [--scope=brand|framework|all] [--filter=<text>] [--pool=<n>] [paths]`: boots or adopts the emulator, seeds it once, then runs the target's own suites on the kit's runner, through the target's own `npm test` (`omega test`). Paths are suite files, folders or quoted globs, read from the folder the command runs in, so at the brand root a path picks its target:
   - `npx omega test --target=<name>`: every suite under the target's `test/`
   - `npx omega test targets/<name>/test/routes/custom`: every suite under that folder
   - `npx omega test targets/<name>/test/rules/user.test.js targets/<name>/test/routes`: several paths compose
   - `npx omega test --target=<name> --filter=owner-can-read`: only the cases whose name holds the text
   - `--pool=<n>` takes only 1, since every suite shares the one emulator
   - `npx omega test --target=<name> --scope=framework`: @omega.js/backend's shipped `test/` against the target; `--scope=all` runs the target's suites, then the framework's
   - A prefix word (`framework:`, `full:`, `mgr:`, `backend:`, `project:`) is refused naming `--scope`; `--layer`, `--reporter`, `--isolation`, `--root`, `--log`, `--offline` and `--seed-campaigns` are refused by name. Nothing runs
   - Pass `--extended` (or prefix `TEST_EXTENDED_MODE=true`) for tests that hit real external APIs (SendGrid, OpenAI, etc.). `--extended` is the CLI shorthand for the shared, unprefixed `TEST_EXTENDED_MODE` env var standardized across all four frameworks; @omega.js/backend propagates it to BOTH the suite processes and the live emulator. See [docs/backend/test-framework.md](test-framework.md#extended-mode-test_extended_mode).
   - Pass `--lane=<name>` for an OPT-IN lane: suites that exist only for a real external service, unreachable by any other run, each behind a gate that prints one skip line rather than failing. Today: `--lane=stripe-live`, which creates test-mode fixtures, forwards REAL Stripe webhooks into the emulator with `stripe listen`, and opens only for an `sk_test_` secret resolved through the ONE env reader (put it in the brand's `.env.testing` overlay). See [docs/backend/test-framework.md](test-framework.md#opt-in-lanes---lane).
6. `npx omega deploy --target=<name>`: deploy Cloud Functions to Firebase
7. `npx omega logs:read --target=<name>` / `npx omega logs:tail --target=<name>`: Cloud Function logs from Google Cloud Logging

> **Important:** every `npx omega ...` command runs at the brand root, `--target=<name>` naming the backend target; inside `targets/<name>/` (any folder of it) the verbs the backend owns run in place (`npm test`, `npx omega emulator`, `npx omega test test/rules`) while a brand-wide verb refuses and prints the root form ([docs/manager/brand.md](../manager/brand.md) § Verbs). A standalone project is its own root and drops the picker. `dist/` is staged output: never edit it.

### For Framework Development (This Repository)

> **🚫 NEVER use `npx omega ...` from the framework repo.** `npx omega` is for CONSUMER projects (where the bin is linked in the target's `node_modules/.bin/`). From the framework repo, use `npm test`, `npm run prepare`, etc. — the `scripts` in `package.json` call the local `bin/` directly.

1. `npm install` — install @omega.js/backend's own deps
2. `npm run prepare` — build once: copies `src/` → `dist/` via prepare-package
3. `npm run prepare:watch` — watch mode
4. `npm test`: the parse audit, then every framework suite against the sandbox brand's backend target (`brands/sandbox-brand/targets/backend`), its emulator booted or adopted. A path narrows it: `npm test -- test/content/blog-auto-publisher.test.js`. `OMEGA_TEST_BOOT_PROJECT` points the run at the bundled fixture or another project ([docs/backend/test-boot-layer.md](test-boot-layer.md))
5. Test in the **designated test consumer**: [`brands/playground-omega/targets/backend`](../../brands/playground-omega/targets/backend), the backend target of the standing in-repo test brand, is @omega.js/backend's consumer for validating framework changes end-to-end ([docs/shared/brands.md](../shared/brands.md)). Its `@omega.js/backend` spec is a `file:` path into this monorepo, so it runs this working tree's build with no linking step (the root `npm start` keeps that build current). Run its verbs at the brand root: `cd brands/playground-omega && npx omega test --target=backend`.

## Architecture

@omega.js/backend's runtime is ONE instance of the `Omega` class (`src/omega/index.js`): `initialize()` initializes Firebase Admin, builds the process services, and wires the built-in functions into `omega.functions`. Every request, event and cron job runs with a `Context` (`ctx`). Supports **two deployment modes**: Firebase Functions (`projectType: 'firebase'`) or Custom Server (`projectType: 'custom'`). See [docs/backend/architecture.md](architecture.md) for the full overview of the instance, dual-mode support, the derived `config.resolved.*` values consumer code reads (`config.resolved.github`, the brand's SOURCE repo `<brand.id>-omega`, which is the repo the CMS routes commit content to), and the services.

For the directory layout of both the @omega.js/backend library and consumer projects, see [docs/backend/directory-structure.md](directory-structure.md).

**The package's public surface is its `exports` map**, spelled the way the sibling frameworks spell theirs: `.` (the instance), `./test` (the test door every backend suite requires: devkit's door passed on, plus `emulator()`, `const { describe, test, emulator } = require('@omega.js/backend/test')`), `./config` (the vendored `@omega.js/config`), `./lib/email-constants` and `./lib/mcp-utils` (the marketing catalog the manager reads, the consumer MCP loader), `./cli`, `./ensure-target` and `./migrate` (the doors the dispatcher and the brand root reach), and `./package.json`. A path the map does not name is refused (`ERR_PACKAGE_PATH_NOT_EXPORTED`); `bin/omega`, `templates/` and the framework's own `test/` stay files on disk, reached by path. Pinned by `test/package/exports.test.js`.

### The consumer entry

```js
// src/index.js (CommonJS, synchronous: Firebase reads the exports at module load)
const omega = require('@omega.js/backend');

omega.initialize({ /* options */ });

module.exports = omega.functions;
```

The package's main export IS the instance; a consumer never writes `new` (the class is exported by name, `Omega`, for tests). `initialize(options)` is synchronous and returns the instance. `omega.functions` is the Cloud Functions map the framework filled; a function of the brand's own joins it before the export line ([routes.md](routes.md#functions-entry-point-srcindexjs)). Every option is optional:

| Option | Default | What it does |
|---|---|---|
| `projectType` | The target's own `projectType` in the config | `'firebase'` or `'custom'`; the config decides, an explicit option wins |
| `resourceZone` | `'us-central1'` | The functions region |
| `sentry` | `true` | Error reporting through `@omega.js/monitoring`; `reportErrorsInDev` (default `false`) extends it to development; the emulator runtime is a testing run, so it never reports |
| `firebaseConfig` | `FIREBASE_CONFIG` | The Firebase project the instance reads as `omega.project` |
| `serviceAccountPath` | `'service-account.json'` | The key a LOCAL script initializes Firebase Admin with (a managed runtime uses its own identity; a `testing` process outside the emulator refuses to load it, so a test run never reaches the live project) |
| `checkNodeVersion` | `true` | In development, exit on a Node.js older than the manifest's `engines.node` (`false` only logs it) |
| `uniqueAppName` | none | The Firebase Admin app name, and the namespace of `omega.storage()` |
| `cwd` / `projectPackageDirectory` | `process.cwd()` / `cwd` | The folder the backend runs from (the built `dist/`), and where the consumer's `package.json` is read |
| `logSavePath` | `false` | A file the logger also writes to |
| `express.bodyParser` | `{ json: { limit: '100kb' }, urlencoded: { limit: '100kb', extended: true } }` | The custom server's body limits |
| `identity` | `true` | Wire the blocking `omega_authBeforeCreate` and `omega_authBeforeSignIn` triggers |
| `useFirebaseLogger` | `true` | In production, route `console` to Cloud Logging's structured logger |
| `env` | `process.env` | The env object the instance reads and writes ([below](#the-env-object)) |

The test runner calls `initialize({ runnerHost: true })`: that alone turns off the Firebase init, the function wiring, the custom server and Sentry.

### The instance (`omega`)

| Member | What it is |
|---|---|
| `config` | The composed `config/omega.json5`, with `config.resolved` (the derived values) |
| `env` | The env reader over the instance's env object (below) |
| `logger` | A `Context` with no request: `omega.logger.log()`, `.warn()`, `.error()` |
| `version`, `cwd`, `project`, `package`, `options` | The framework version, the folder it runs from, the Firebase project (`projectId`, `resourceZone`, the URLs), the consumer's `package.json`, the resolved options (`options.env` carries every secret, so it is not enumerable: a print of `omega.options` by itself leaves it out) |
| `firebase.admin`, `firebase.app`, `firebase.functions` | The Admin SDK, the initialized app, and the `firebase-functions/v2` SDK (`null` in custom mode) |
| `functions` | The Cloud Functions map the consumer exports |
| `server` | `{ app, server }` once a custom-server backend listens, else `null` |
| `handlers` | The pre/post hook bag, keyed by function name ([routes.md](routes.md#new-event-handler)) |
| `utilities`, `email`, `ai`, `push`, `storage(options)` | The process services, built once: `utilities` with the instance, so it is there before `initialize()`, `storage` in `initialize()`, and `email`, `ai` and `push` on their first read, since the first two load every mail and AI library |
| `createAccount({ kind, email, password })` | Make an account from code, for a person or for a program ([common-operations.md](common-operations.md#make-an-account-from-code)) |
| `sentry` | The capture handle, `null` when reporting is off |
| `routes.run(name, { req, res }, options)` | Run a request through the pipeline as the named consumer route, from the consumer's own function |
| `events.run(name, payload)` | Run an event handler through the dispatcher (a relative name loads `<cwd>/events/<name>.js`) |
| `require(name)` | Resolve a dependency from the framework's own module context |
| `getEnvironment()`, `isDevelopment()`, `isProduction()`, `isTesting()` | The environment ([environment-detection.md](environment-detection.md)) |
| `getApiUrl()`, `getWebsiteUrl()`, `getParentUrl()`, `getParentApiUrl()`, `isParent()` | The URL helpers, local in development and testing |

### `Context` (`ctx`)

One class for routes, events and cron (`src/omega/context.js`, its methods mixed in from `src/omega/context/`). One instance wraps one request, or one trigger invocation; `ctx.request` is `null` outside HTTP.

- **Fields**: `omega`, `req`, `res`, `id`, `tag`, `meta` (`{ startTime, name, environment, type }`, `startTime` a `{ timestamp, timestampUNIX }` pair naming one whole second), `startedAt` (the same start in milliseconds, for a duration), `tmpdir`, `data` (the validated input), and `request.{method,url,path,headers,body,query,data,geolocation,client,type,referrer,multipart,addressFrom,edgeKey}`.
  - `request.addressFrom` says who named the caller's address, and `request.edgeKey` how the request stands with [the brand's edge key](../manager/edge.md#the-edge-key): `valid`, `missing` or `none`.
  - `id` stands in the front of every line of the request. It is Google's own id of the call, else the first part of its trace id, else a fresh one.
  - `uid` is the account the lines name, or `null`: the one `forUser()` gave, else the signed-in caller. An event's context is given its account as it is made, so its usage counter names it too ([logging.md](../shared/logging.md#whose-line-it-is)).
  - `tmpdir` is the request's own folder, its uploaded files in it. It is removed once the request has answered, so a handler that goes on working after its answer copies what it needs first.
  - `callerId` tells callers apart for a service outside: the signed-in caller's uid, else the request's address, else the id the context was given (a background job's own), else `unknown`.
- **Request services**, each built on first read: `ctx.user` (a `User` from `@omega.js/account`, signed out until `authenticate()` resolves the caller), `ctx.usage`, `ctx.analytics`, `ctx.email`, `ctx.ai`, `ctx.jobs`, `ctx.push` (the instance's own), and `ctx.metadata(metadata, document)`.
- **Methods**: `log warn error info debug notice critical emergency` and `setLogPrefix()`; `respond(payload, options)`, `redirect(url, options)`, `report(error, options)`; `authenticate(options)`; `parseMultipart(options)`; and `getEnvironment()` with the three checks, forwarded from the instance.
- **Work for somebody else**: `ctx.forUser(uid)` answers a context whose lines and mails name that account, with its own `email`, `analytics`, `ai` and `metadata`.
  - The request, the caller, the usage counter and the answer are shared. So `ctx.user` is still who called.
  - The context it is called on stays as it is, so a job on many people at once never mixes them up.
  - With no id, or the one it names already, it answers itself.

```js
const customer = ctx.forUser(data.uid);   // once the caller may act on that account

customer.log('Subscription checked');     // the line names the customer
```


### The handler contracts

Every handler receives ONE object and destructures what it needs; everything in it is also on `ctx`:

```js
export default async ({ ctx, omega, user, data, usage, analytics }) => { };       // routes
export default async ({ ctx, omega, user, context, change, snapshot }) => { };    // auth and Firestore events
export default async ({ ctx, omega, context }) => { };                            // cron jobs
export default async ({ ctx, omega, user, data, job, files, progress }) => { };   // background jobs
```

- Every handler file (route, schema, event, cron job, auth hook, payment transition, the consumer `mcp.js`) is an ES module with one default export, the form a web page module already takes.
- ONE loader, `loadHandler(filePath)` (`src/omega/libraries/load-handler.js`), reads the default export of routes, schemas, events, cron jobs, auth hooks and payment transitions through devkit's one read; a CommonJS handler is refused by name: `<file> must be an ES module with one default export (export default async (...) => {})`.
- A route goes through `loadRoute(filePath)` beside it, which also reads its [`privateBody`](routes.md#a-route-whose-body-is-somebody-elses-words), and a background job through `loadJob(filePath)`, which also reads its [`failed` and `fromPage`](background-jobs.md#the-jobs-file).
- The same loader reads the consumer's other files: a payment provider (`payment-providers/<productId>.js`, a class), the settings `defaults.js` (a function) and a connection provider (`connections/<name>.js`, an object, `loadHandler(file, 'object')`).
  - A payment provider's `productId` is lowercase letters, digits and hyphens: `providerPath()` of `libraries/load-provider.js` builds its path, and the admin payment route answers any other id 400, loading nothing.
- The consumer `mcp.js` is read by the same devkit check with the array kind (`src/mcp/utils.js`); its refusal: [mcp.md](mcp.md#consumer-mcp-tools).
- A handler's body uses `import` and `import.meta.dirname`; where its loads sit is the load rule below. Helper modules beside it and the entry `src/index.js` stay CommonJS.
- No top-level `await`: the file is loaded by `require()`, which refuses an async module. An `await` goes inside the default export.
- The load rule: a runtime module (any file under `packages/backend/src/omega/`, its own routes included) loads what it reads at the top of its file: `require` in a CommonJS module, a static `import` in an ES module handler. A framework file loads its own packages plainly; `omega.require()` is the brand's method.
  - One framework file keeps `omega.require()`, for a heavy library one path needs: `libraries/email/transactional/index.js` loads `@sendgrid/mail` for a real send alone, never a captured one. Devkit's `shrink-photo.js` loads `sharp`, for a photo alone.
  - A brand's own handler is not held to it: a lazy load inside its default export is `await import()`, and no guard scans brand code.
  - A load inside a function carries a one-line comment naming its reason, one of five:
    - a path known only at the call (`loadHandler()`, `loadProvider()`);
    - a circular require (the Omega instance read at call time);
    - a heavy library one path needs (the Stripe and Anthropic SDKs, the MCP SDK);
    - the require cache's current copy;
    - a mode the process may not run (`server.js` for custom-server mode, Sentry, the development checks).
  - A route provider library binds as its whole module (`const StripeLib = require(...)`, never destructured), so a test's method swap on the module reaches it; the lazy load of an SDK belongs to the library (`require('stripe')` inside `init()`).
  - `test/pipeline/route-top-level-loads.test.js` names each `require(` or `import(` inside a function of the framework's own built route files (`dist/omega/routes/**/*.js`); a method call such as `omega.require(` passes.

A route answers through `ctx.respond()`. An event's `user` is the trigger's Auth `UserRecord`; a route's `user` is the caller's `User`. Recipes: [routes.md](routes.md).

### Services

`src/omega/services/` holds one class per service, one shape: `class X { constructor(owner) }`. A process service takes `omega` and is built once, `utilities` with the instance and the rest in `initialize()`; a request service takes `ctx` and is built on first read. A route never constructs one: it reads it off `ctx` or `omega`.

| Service | Owner | Reached as |
|---|---|---|
| `utilities.js` | `omega` | `omega.utilities`: collection and user iteration, the cached document read, [a list's page and one record](routes.md#a-list-in-your-own-route), `randomId()`, `slugify()` (@omega.js/client's one slugifier, [client/modules.md](../client/modules.md#slugify-slugifyjs)), `sanitize()`, `trim()` |
| `storage.js` | `omega` | `omega.storage({ name })`: a named local JSON store |
| `user.js` | `omega` | Installs the id generators on `@omega.js/account`'s `User`, so every `new User(doc)` mints real ids |
| `usage.js` | `ctx` | `ctx.usage`: the counted-feature gate ([usage-rate-limiting.md](usage-rate-limiting.md)) |
| `analytics.js` | `ctx` | `ctx.analytics`: GA4 events as the caller |
| `jobs.js` | `ctx` | `ctx.jobs`: starts a [background job](background-jobs.md), for work that takes longer than a request may |
| `metadata.js` | `ctx` | `ctx.metadata()`: a document's metadata block |
| `settings.js` | `ctx` | The pipeline's validation step into `ctx.data` |

Email and AI live in `src/omega/libraries/email/` and `libraries/ai/`: `omega.email` and `omega.ai` log through the instance's logger, `ctx.email` and `ctx.ai` through the request.

- `omega.push` lives in `src/omega/libraries/push.js`: notifications to the brand's own phone apps, straight at Apple ([architecture.md](architecture.md#notifications-to-a-phone-app)).

### What a print shows

- The instance, a `ctx` and the request services hold secrets: the env's keys, the request's credential headers, the caller's document, the GA4 secret, the usage whitelist, each AI provider's key.
- So each of these classes says what a print of it shows: a short list of safe facts, never its contents, at any depth and inside any other object.
- ONE helper, `printAs(Class, summary)` (`src/omega/helpers/print-as.js`), sets the two hooks every printer honours on the class's prototype, not enumerable:
  - `util.inspect.custom` (`console.log`, `util.inspect`, `util.format`);
  - `toJSON` (`JSON.stringify`, the Firebase logger, Sentry).
- Code reads every field as before; only a print changes.

| Class | What a print shows |
|---|---|
| `Omega` | `version`, `brand` (its id), `project` (its id), `cwd`; printable before `initialize()` |
| `Context` | `id`, `tag`, `meta`, `method`, `path` (without its query, which can carry a key), `uid` (the account its lines name: a print builds no service) |
| `Usage` | `key`, `uid`, `resolved` |
| `Analytics` | `initialized` |
| `AI` | `tokens` |

- It is an allow-list, the way a user line is logged (`projectUserForLog`): a secret a class gains later stays off every print until somebody adds it to the summary. A new class that holds a secret gets a summary the same way.
- **Not covered**: printing one plain part by itself, such as `ctx.req`, `ctx.request.headers`, `ctx.user` or `omega.firebase.app`. Pass those through the log helpers of `src/omega/helpers/log-redaction.js` (`redactHeadersForLog`, `projectUserForLog`, `redactDataForLog`) first.

### The request pipeline

Every request (the deployed `omega_api`, a consumer's own function through `omega.routes.run()`, the custom server) passes ONE ordered list of named steps in `src/omega/pipeline.js`: the route guard, the dev-only guard, the options, multipart, the request log, wakeup, the handler load, authenticate, usage, the user log, analytics, validation, trim, sanitize, the handler. Each step returns true when it ended the request. The options a consumer's `omega.routes.run()` passes (`authenticate`, `setupUsage`, `setupAnalytics`, `validate`, `includeUnknown`, `sanitize`, `schema`, `parseMultipart`, `routesDir`, `schemasDir`) are in [routes.md](routes.md#the-pipeline-options).

- **One check stands before them all**: a deployed backend that holds the brand's edge key ends a request that did not come through `api.<domain>` with a 403 ([the API answers at one address](routes.md#the-api-answers-at-one-address)). The MCP endpoint has it too.
  - A browser's question ahead of a call from another site (CORS preflight) is answered at every address.

### The one schema system

A route's schema file exports a function of the request, `({ user, body, query, path, method, headers, geolocation })`, and returns a plain field declaration (`{ limit: { type: 'number', default: 10, max: 100 } }`). ONE adapter, `src/omega/helpers/schema.js`, turns it into a zod schema and validates with it; a split on the plan, the request or the input is ordinary code in the function. A sent value of the wrong type is refused 400 naming the field, bar the legal string forms a query string or a form carries; the author's default coerces and is never judged. The vocabulary, the full example and the split kinds: [schemas.md](schemas.md).

### File map (`src/omega/`)

| Path | What it holds |
|---|---|
| `index.js` | The `Omega` class and the one instance: `initialize()`, the function wiring, the environment and URL helpers |
| `context.js`, `context/` | The `Context` class; its logging, response, authentication, parsing and client-info concerns |
| `pipeline.js` | The request pipeline's steps |
| `router.js` | `omega_api`'s dispatch: the MCP endpoint, a company's route under `/omega/company/`, else the framework's route (a consumer route rides its own function) |
| `framework-dirs.js` | The framework's own `routes/`, `schemas/` and `jobs/` paths, `resolveRoutePath()` (a request's route path in them), `companyRouteOf()` (the company's route it names) and `schemasDirOf()` (the schemas folder of a served path). A leaf the pipeline, the router, the custom server, the MCP tools, the background jobs and the build load |
| `events.js` | The event dispatcher behind every trigger and `omega.events.run()` |
| `cron.js` | The cron runner: the framework's jobs, then the consumer's `hooks/cron/<schedule>/` |
| `server.js` | Custom-server mode: the same routes on an express app |
| `services/` | The services above |
| `helpers/` | Pure helpers: the schema adapter, log redaction, the resolved config, safe compare |
| `libraries/` | Email, AI, payment, analytics, content, the env reader, and the provider libraries |
| `routes/`, `schemas/` | The framework's built-in routes and their schemas |
| `events/` | The framework's auth, Firestore and cron handlers |

### The wakeup short-circuit

Any request carrying `wakeup` in its data (query or body) is answered `{ wakeup: true }` by the request pipeline's `wakeup` step and goes no further ([pipeline.js](../../packages/backend/src/omega/pipeline.js)). The check runs BEFORE the route module is loaded and before the caller is authenticated, so the request costs one cold start and nothing else. There is no dedicated ping route and none is needed: every route is the same warm-up at the same price.

The frontend half is `omega.request(WAKEUP_ROUTE, { wakeup: true })` ([docs/client/index.md](../client/index.md), which lists every page and surface that fires it) — web, desktop and extension all warm the function ahead of the first user action that needs it ([#637](https://github.com/omegajs-dev/omega/issues/637), [#644](https://github.com/omegajs-dev/omega/issues/644)).

### Custom-server mode — `projectType: 'custom'` ([#584](https://github.com/omegajs-dev/omega/issues/584))

- **The brand's config is the switch**, not an init flag: the target's own `projectType` in `config/omega.json5`, `'firebase'` (the default) or `'custom'`. [A brand may have one of each](../shared/config.md#a-brand-with-both-kinds).
- `initialize()` resolves it off the loaded config, so a consumer's `src/index.js` stays the same two lines in both modes. An explicit `initialize({ projectType })` wins for a caller that means to override it.

Custom mode serves the SAME routes, with the same schemas, request pipeline, services and `.env`, on an Express app on the env's `PORT` (the framework's routes mount under `/omega/`, [a company's](../manager/company.md#the-address) under `/omega/company/`, a consumer's at their own path, the URL shape Firebase mode serves) (`src/omega/server.js`, exposed as `omega.server`) for a container host (Render and the like) instead of as Cloud Functions. `firebase-functions` is not even loaded (`omega.firebase.functions` is `null`); `firebase-admin` still is, so Firestore, Auth and the rest of the Admin SDK work exactly as before.

- **It has no triggers and no schedules.** Those are Cloud Functions, and this mode exports none: no auth, Firestore or cron handler runs, a hook of your own included.
  - A sign-up ends with its record. `POST /omega/user/activity` writes the job of [the slow work](auth-hooks.md#the-steps-of-a-sign-up) and nothing runs it: no welcome mail, no referral, no mailing list, no `on-signup` hook.
  - A payment webhook is saved to `payments-webhooks/{eventId}` and nothing reads it, so no order or plan changes.
  - A [background job](background-jobs.md) cannot be started: `ctx.jobs.start()` throws and says why.
  - A deleted account loses its sign-in alone and at once, with [no wait](personal-data.md#the-wait), and a data request stays `pending`: nothing runs what [the two](personal-data.md) need.

What it takes away is the **Firebase lane**, and `src/cli/utils/project-type.js` is the ONE home of that list. Each verb refuses loudly, names the mode, names the lane that replaces it, and exits 1 — a refusal that read green would look like a deploy that happened:

| Verb | In custom mode |
|---|---|
| `omega deploy` | REFUSED — a custom backend publishes through its host; put that command in this target's `deploy` script, which the brand-root `omega deploy` runs |
| `omega dev` | REFUSED: there are no Cloud Functions to emulate; this target's own `start` script boots the server on `PORT`, and the brand-root `omega dev` runs it |
| `omega serve` | REFUSED — `npm start` boots the server on `PORT` |
| `omega emulator` | REFUSED — there are no Cloud Functions to emulate |
| `omega test` | Runs, with no emulator: it skips the emulator boot, the hosting health check and the account setup, then runs the discovered suites. A unit case that reads `firebase.json` or a rules file skips when the file is absent; any other suite that needs the emulator fails on its own assertion |
| the verbs' scaffold | Runs, minus the Firebase-only half ([#614](https://github.com/omegajs-dev/omega/issues/614)) and minus the brand-owned scripts ([#689](https://github.com/omegajs-dev/omega/issues/689)) — see below |
| `omega build`, everything else | Unchanged — a custom backend stages `src/` → `dist/` like any other |

**The scaffold writes no Firebase-only artifact** in custom mode ([#614](https://github.com/omegajs-dev/omega/issues/614)): no `firebase.json` (deploy targets + emulator config), no `firestore.rules`, no `database.rules.json`, no `storage.rules`, no `firestore.indexes.json`, and no compiled `dist/firestore.rules`, which nothing in this mode deploys. The checks that maintain those files (every firebase.json check, the rules and index seeds) come off the run with them; the same `project-type.js` table names both lists. Everything else is the identical scaffold: the config, `.firebaserc`, the service account, the project directories, the defaults. Skipping is not deleting: a custom project that authored a `firebase.json` (or rules) of its own keeps it exactly as written, migrations included.

**The script sync turns per KEY** ([#689](https://github.com/omegajs-dev/omega/issues/689)): the scripts running a verb this mode refuses (`start`, which runs `omega dev`, and `deploy`) are the BRAND's, never written and never scaffolded (no placeholder to delete), while `test` and every other script stay framework-owned like anywhere else. `CUSTOM_OWNED_SCRIPTS` in `project-type.js` is the one home of that list, DERIVED from `FIREBASE_ONLY_VERBS` (every script whose command runs one of those verbs), and both writers read it: this framework's scaffold, and the manager's workspace walk through `@omega.js/backend/ensure-target`.

The brand-root side of it — how the manager deploys, tests and boots a custom backend — is in [deploys.md](../shared/deploys.md) and [manager/index.md](../manager/index.md).

### The env reader (`libraries/env.js`) — #581

Every framework read of a brand-supplied env key goes through ONE reader; nothing under `src/omega/` touches `process.env.<KEY>` directly except the runtime's own vars (`FIREBASE_CONFIG`, `FUNCTIONS_EMULATOR`, `GCLOUD_PROJECT`, the `OMEGA_*_PORT` map, the test-mode switches).

- `env.get('KEY')` — the resolved value, empty reading as absent. A key the env schema does not declare **throws** (`UnknownEnvKeyError`): a typo used to resolve to `undefined` forever.
- `env.has('KEY')` — the switch every optional provider gates on.
- `env.require('KEY')` — value or `MissingEnvKeyError` (code 500) naming the key and the fix.
- `env.assertRequired('backend')`: the **boot guard**, run by `initialize()`: every required key of the schema, validated in ONE pass, with ONE error listing everything missing. A brand's backend refuses to boot in **every environment**, development included: the keys are one `npx omega manage` away, and booting without them only moves the crash to a customer's first order email ([#569](https://github.com/omegajs-dev/omega/issues/569)). The single advisory lane is a process with no consumer `config/omega.json5`, the framework booting itself, where there is no brand for a manage run to have minted keys into; it warns and continues. The self-test fixture is brand-shaped, so `omega test` seeds its required keys from the fixture's own config values (`ensureFixtureEnv`), the same way manage mints a real brand's.

- `env.getEnvironment()`: the runtime environment of `process.env`, and so what `omega.getEnvironment()` returns for an instance booted on it; `omega.env.getEnvironment()` is always the instance's own answer. It is `@omega.js/config`'s ONE environment module re-exported ([#817](https://github.com/omegajs-dev/omega/issues/817), the contract in full: [docs/shared/config.md](../shared/config.md)), the same four functions @omega.js/desktop, @omega.js/extension and @omega.js/web answer with, so the three names the `.env.<environment>` overlay files are spelled with (#586) and the three the runtime answers are ONE vocabulary. It is reachable here because the provider libraries below hold no instance handle. It reads ONE input, `OMEGA_ENVIRONMENT`, which `initialize()` sets ONCE right after the `.env` cascade loads, from `envEnvironment()`, the ambient answer, whose rules are: an already-set `OMEGA_ENVIRONMENT` stands (a test lane writes `testing` there, the one way a run is a test run, and the emulator `omega` starts is one: it names `testing` on its Functions process), an explicit `ENVIRONMENT=development` or a `FUNCTIONS_EMULATOR` process no lane named an environment for is development, and "no signal" resolves to **production**, because a deployed Cloud Function has no `FUNCTIONS_EMULATOR` and often no `ENVIRONMENT`. Nothing re-sniffs a raw signal at read time, and a process whose lane never named one throws by name. The bare `env.environment()` alias is gone: the name is the one every surface uses.

**One key, every environment** ([#586](https://github.com/omegajs-dev/omega/issues/586)) — the reader never decides WHICH name to read. A key whose value must differ between a local run and a deployed one is supplied by the brand's `.env.<environment>` overlay under the SAME name, and the cascade has already resolved it before anything reaches `env.get()`. So a brand puts its `sk_test_…` in `.env.development` and its live key in `.env`, and `Stripe.init()` still calls `env.get('STRIPE_SECRET_KEY')`. There is no `<KEY>_DEV` twin and no live-shape guard: every key is equal and its value is trusted.

**Which key the emulator charges is the BRAND's answer, not a guard's** ([#586](https://github.com/omegajs-dev/omega/issues/586)). The backend uses whatever key the env chain resolves for the running environment, whatever that key turns out to be, and it never inspects a value to decide. Putting the TEST key in `.env.development` is what keeps a live key out of the local emulator, and it is the brand's own opt-in: onboarding writes only the base `.env`, so a brand with no overlay runs its local emulator on whatever `.env` holds. Since the `_DEV` twins were removed nothing else stands between a live key and a local run, so a brand that puts a live key in `.env` and writes no overlay CAN charge a real card from the emulator. Write the overlay.

The key inventory (owner, targets, generated-or-third-party, required, description) lives in `@omega.js/config`'s env schema — the same list the manager mints from and the composer below delivers from: [docs/shared/config.md](../shared/config.md).

### The env object

- **`omega.initialize({ env })`** takes the env object the instance reads and writes, `process.env` by default, so two instances in one process each keep their own.
  - The main use is a test: it hands over a copy of its own and never changes `process.env`.
- **What reads the instance's env**:
  - the boot: the `.env` cascade, the config load, the required keys, the values it exports, the Firebase start, error reporting, the custom server's `PORT`;
  - the four environment calls and the URL getters' ports;
  - every `Context`: the admin key, its `usage` and `analytics`, the debug switch, the marketing roles, the capture gate;
  - the MCP endpoint's admin key, `GET /omega/health`, and the test-mode watcher, which flips the mode on that object;
  - every live payment call, from a route, a webhook or the trial sweep;
  - a transactional email's SendGrid key, and the one an unsubscribe link's suppression is sent with.
- **`omega.env`** is the reader over it. `envReader({ env })` of `libraries/env.js` builds one over any env object; the module's own `get`, `has` and `require` take `{ env }` too, and read `process.env` without one.
- **These functions take `env` themselves**, a key of their options with `process.env` as the default:
  - `verify` (reCAPTCHA), `validate` (email), `inferContact`, `buildUnsubscribeUrl`, `Marketing.roleOff`, `Marketing.roleOn`, `Marketing.rolesOff`, `resolveAuthInfo` and `isAdminKey` (MCP);
  - `isCapturing` and the newsletter's `generate`, whose default is the instance's env instead;
  - `assertLicensedPayments` and each payment provider's `init`, which keeps one client or token per env object;
  - PayPal's, Chargebee's and Coinbase's `request`, which hands it to `init` and never to the fetch, Chargebee's `setMetaData`, Stripe's `resolvePriceId` and PayPal's `resolvePlanId`;
  - the `test` AI provider's `request`, where no instance is in scope.
- **A caller that holds the instance hands them its env**: `verify(token, { env: instanceEnv(omega) })`. Read a key with `omega.env`, and hand the object on with `instanceEnv(omega)`, never `omega.options.env`. A payment library's `fetchResource` and `getRefundDetails` read it off the `ctx` they are given.
- **Every other library and route** reads its key through the module's plain reader with no `env`, so from `process.env`.
- **A CLI command** is built with `{ firebaseProjectPath, argv, options, env }` and keeps `this.env`: every key it reads, the ports it publishes and every program it starts use that object. firebase-admin reads `process.env` alone, so the emulator's hosts and project are set there too.
  - The test verb sets its whole run env there, the emulator verb's seed only those hosts and that project ([what a `test/_init.js` finds](test-framework.md#what-a-hook-finds-on-processenv)).
- The rule across the packages: [docs/shared/config.md](../shared/config.md#the-env-option).

### The env cascade — #678

`dist/.env` is **generated output**, composed on every verb that stages ([#678](https://github.com/omegajs-dev/omega/issues/678)). Nobody has to run a manage first for a brand-root key to reach the artifact.

- **The human files, and one machine file.** Humans and the manager edit the `.env` of the brand root and the one of its company. A target's own `.env` is OPTIONAL: a per-key override you write by hand. No machine writes either target `.env` or brand `.env` values into a target. `dist/.env` is the machine's, regenerated from scratch on every stage.
- **The levels, weakest first**: company `.env` ← brand `.env` ← target `.env`, each overlaid by its own `.env.<environment>` file (#586).
  - They are folded by `@omega.js/config`'s one `.env` fold (`composeTargetEnv`, the same fold every runtime load uses, [#1402](https://github.com/omegajs-dev/omega/issues/1402)).
  - Files only, never the shell, so a build produces the same artifact under any terminal. An empty value never claims a key.
- **The schema is the only filter.** A key rides down from the company/brand levels when an `ENV_SCHEMA` entry claims it, names `backend` in its `targets`, and sits in a file group.
  - An entry claims by name OR by pattern: the `CONNECTIONS_<PROVIDER>_CLIENT_ID`/`_SECRET` family composes. A desktop signing key stays out of the functions upload.
  - The target level passes through UNFILTERED: placing a key in the target's own `.env` is the targeting.
- **`deliverAs` renames on delivery, one file at a time**: the brand's `GOOGLE_ANALYTICS_SECRET_BACKEND` arrives as `GOOGLE_ANALYTICS_SECRET`, the one name the runtime reads, and is judged at its own level like every other key, so a target `.env` holding either name beats the brand's.
- **The backend's process loads name no target.** A load from `dist/` (the emulator, `omega test`, the runtime) reads the composed `dist/.env` as its target level, so the brand and company files above it add only keys the artifact leaves out, such as the developer-tooling `CLAUDE_CODE_OAUTH_TOKEN`, and never change a value the artifact holds.
- **The dev server restages** on a change to the target, brand-root, or company `.env`: the watcher resolves all three through the chain (`envWatchInputs`), never a hard-coded path.
  - An edit in the `config/` folder of the target, the brand or its company restages too, and the log names which: `Re-staged dist/ (company config changed)`. So does an edit of [the company's backend code](../manager/company.md#backend-code), `company src changed`.
  - A file saved while the first stage runs is staged once that one has ended ([the one watcher](../devkit/index.md#the-one-file-watcher)).
- **Each lane stages for ONE environment** (#586): `omega build` and `omega deploy` compose base + `.env.production`, the emulator base + `.env.development`, `omega test` base + `.env.testing` — `stageFunctions({ environment })`, and the stage WATCH keeps the boot's own environment, so a hot reload can never swap the artifact's overlay mid-run. No other environment's file ever rides the upload.
- Delivered key NAMES and the layer each came from are logged; a value never is.
- **A value Firebase would decode differently is refused at staging**, naming the key: Firebase's own `.env` reader decodes backslash codes dotenv leaves alone. The rule: [docs/shared/config.md](../shared/config.md).

### Test framework

- `npm test` (`npx omega test --target=<name>` at the brand root) is the one entry: it runs every suite the kit's runner finds under the target's `test/` against a **real Firebase emulator** (real Firestore/Auth, never mocked).
- Suites are organized by concern (`test/unit/`, `test/routes/`, `test/events/`, `test/rules/`, …) rather than runtime layers. See [docs/backend/test-framework.md](test-framework.md).

**The verb prepares once, then starts the kit's runner** ([test-framework.md](test-framework.md#the-runner)):

- It refuses a scope word and the retired runner flags, checks the paths against the suites before anything boots, stages `dist/`, and boots or adopts the emulator.
- Its pre-flight runs once, in its own process (`src/cli/utils/test-run.js`): the install check, hosting health, project match, the persona seed, the accounts' rules roles, the connect trap, then each `test/_init.js` `setup()`.
  - `test/_init.js` is devkit's factory, an ES module's default export, `export default ({ projectRoot, config, omega, ctx }) => ({ accounts?, setup?(ctx) })`, and a broken one fails the run naming the file.
- It writes the run's facts to one file named by `OMEGA_TEST_RUN`, then starts `workkit test --pool=1` in the target through devkit's `runScopes`: each suite file in its own process, one at a time, ending on the kit's totals line.
- After the last suite it holds the documents the suites left to [omega's field names](firestore.md#the-fields-every-document-shares). A green run that breaks them exits 1 ([the check](test-framework.md#the-check-of-the-documents)).
- A suite registers cases with `describe` and `test` from `@omega.js/backend/test` and checks with `node:assert/strict` (`assertSuccess` and `assertError` for omega's response shape).
- `await emulator()` answers the run's helpers, built once per file: `http` (`http.as('<persona>')` signs in), `accounts`, `firestore`, `cron`, `jobs`, `admin`, `omega`, `ctx` (a real `Context` on it), `rules`, `config` and `payments`.
- `--filter`, `--lane` and `--extended` shape the run, and the verb's one tee, `logs/test.log`, holds the runner's output too.

**A plain run reaches nothing past this machine.**

- `emulator()` installs the connect trap (devkit's `src/test/connect-trap.js`) in each suite process, and the verb in its own before the setups.
- A TCP connect or DNS lookup to any host but this machine (`127.0.0.1`, `::1`, `localhost`, and the unspecified `0.0.0.0` and `::` a bind probe resolves) throws `CONNECT_TRAP`, so a suite that requires the framework tree can never reach live Firebase with whatever `.env` and `.omega/secrets/` carry, while the emulator on loopback stays reachable.
- `--extended` and `--lane=` runs exist to reach real services, so no trap is installed there.

**The package ships `test/` as raw source** (a `files` entry beside `dist/`), since a lane run starts the kit's runner in the installed package:

- Every framework suite requires the framework through `../../dist/…` rather than `../../src/…`, and `@omega.js/devkit` / `@omega.js/config` / `@omega.js/account` through `../../dist/vendor/…`: `src/` never ships and those packages never publish.
- In the monorepo `dist/` is the prepare output the root watch keeps fresh: edit `src/`, and the suite reads it once the watch has copied it.
- `test/package/suite-portability.test.js` runs devkit's `portabilityBreaks` over `test/` against the published `files` list, so a suite that reaches back into `src/` or a devDependency fails at home instead of in a consumer ([devkit/index.md](../devkit/index.md)).
  - Its `monorepoOnly` list, in that pin, names the helpers that build scratch targets from the monorepo, so the suites that take them run only there.

The unit suites ship in `test/unit/`, suites like every other: `registration.test.js` (index.js boots the installed framework; every dispatched route resolves and its imports load) and `rules-posture.test.js` (every Firestore/Storage path the brand opens is declared in the suite, so adding a rule is deliberate) are skeletons the brand OWNS and edits, copied once; `socket-free.test.js` (the trap is armed, and refuses) is the framework's, rewritten to the shipped copy on every verb. They pass on a freshly scaffolded target and need no emulator, so they run on a custom-server backend too.

### Test coverage

Every feature ships with tests at EVERY surface it exposes: logic (`test/routes/`/`test/events/` handler suites against the real emulator), wiring (route round-trips over `http.as(...)`: registration, auth gates, schema validation; this IS @omega.js/backend's end-to-end), and rules (Firestore security-rules suites when rules change). @omega.js/backend has no UI layer: a feature's UI coverage lives in the consuming frontend (web, extension, desktop). Skip a surface ONLY when the feature genuinely doesn't have one; "the handler test already covers it" is NOT a reason to skip the route round-trip. Content gets none, and neither does what omega makes from it ([what needs no test in a brand](../shared/testing.md#what-needs-no-test-in-a-brand)). See [docs/backend/test-framework.md](test-framework.md).

## CLI

At a brand root, `npx omega <command> --target=<name>` (bins `omega`, `omg`, `mgr`, all the same context-aware dispatcher): [docs/manager/brand.md](../manager/brand.md) § Verbs is where every verb runs, and a target folder refuses. A standalone project is its own root and drops the picker.

| Command | Description |
|---|---|
| `emulator` | Start Firebase emulators (auth/firestore/functions/database/storage); fronts the public hosting port with the mkcert HTTPS proxy (`--no-https` for plain http). Every port it takes is its own from the moment it is picked until the command ends, so a second brand's stack started in the same second comes up beside it; one that found a port taken says so, `Ports in use, moved: auth to 9100`. It names every port to firebase-tools, the hub's, logging's, Eventarc's, Cloud Tasks' and Firestore's web socket's too, through `firebase.resolved.json`. A second hosting site alone gets a number firebase-tools picks itself, hosting's + 5. Hosting never takes port 5001 ([config.md](../shared/config.md#port-auto-allocation-n7)). A stop takes the whole family: firebase-tools puts each java emulator in its OWN process group, so the stop path signals the pids it recorded at boot, ends every process carrying the stack's own temp folder in its environment, a jar whose firebase died before that record too, sweeps whatever orphaned outside both on this run's own ports, and only then verifies those came back free. The stop path, the boot's record reap and its orphan reap all end processes through devkit's `endProcesses` (SIGTERM, the grace, SIGKILL, a second grace before any port is checked); both reaps re-read a survivor's row and force it only while it still proves to be theirs. A boot that never comes up takes the same path before it reports ([#304](https://github.com/omegajs-dev/omega/issues/304)). EVERY stop path runs it: Ctrl+C (SIGINT), `omega dev`'s stop (SIGTERM), and a closed terminal (SIGHUP) are heard through `hearStop` in [@omega.js/devkit's src/stop-signals.js](../../packages/devkit/src/stop-signals.js), from before the boot on. One ask, however many copies of it npm hands on, waits out the stop path of any firebase the command spawned, one still booting or seeding too, through to the end of its orphan sweep, so one Ctrl+C leaves no emulator, java jar, or reload watcher behind ([#629](https://github.com/omegajs-dev/omega/issues/629)). A stop while the target still stages gives the stage 2 s to settle and takes down a firebase it went on to spawn, so a boot that never settles ends too. The command then exits with the signal's code (130, 143 or 129). A second ask ends everything under the command at once, and the next boot clears what that leaves. A command ended by force takes the whole stack with it too ([devkit/index.md](../devkit/index.md#a-forced-end)). A boot also reaps the leftovers of a previous run BY PID, from that run's own record, before overwriting it (the port sweep cannot see a watcher that binds nothing), and it signals only a recorded pid whose LIVE command line still reads as this project's emulator machinery, so a recycled number that reads as anything else is left alone. A record that names no root pid of its own is no kill order at all: staleness is proved BY the root, and an unprovable root over a live stack would read as pure leftovers ([#721](https://github.com/omegajs-dev/omega/issues/721)). The allocator's probe and firebase-tools' bind are two moments, and a program that is no omega run can take a port in between. So a boot that dies on a port taken in that window (firebase-tools' own `Port N is not open` check; node's `EADDRINUSE` wording is read at parse level too) re-allocates around the port it could not bind, republishes the map, and boots again, up to three boots in all, each without the ports lost before it. Hosting never dies of a taken port: firebase-tools moves it to the next free one without a word, so the first `Local server` line that names another port than the one omega gave is the loss. The HTTPS server in front starts before the map is published and before firebase, checks its port once more, and its loss is retried the same way. A java emulator (Firestore, Realtime Database, Pub/Sub) that loses its port says so only in its own `<name>-debug.log`, and Pub/Sub lives on, so a boot reads the logs written in this boot twice a second until it is ready, once more at ready, and when it dies, and is retried around that emulator's port. A lost port wins over a ready line printed in the same moment. Any other fault they name is not retried: the boot's error ends on which emulator logged it and its own cause lines. When they name none, a boot that dies while a stranger holds one of its ports is retried the same way. So is a firebase-tools that crashed on a port it lost after its own look at it (the hub's, logging's, Eventarc's or Cloud Tasks', say): it prints `An unexpected error has occurred.`, and its debug log alone names the port. Neither retries once the run was asked to stop. After the third the report names every port that was lost and, where lsof can identify it, the pid holding the last one, and never signals it; `test/commands/emulator/port-retry.test.js` proves the auth, hosting and Pub/Sub losses against the real firebase-tools child, and the ones only a stand-in can time against a stand-in `firebase`. The record reap waits for the pids it took to actually be gone before anything probes a port, so a shutdown still unwinding can never answer "free" for a port it is about to keep ([#778](https://github.com/omegajs-dev/omega/issues/778)) |
| `dev` | The dev loop the target's `start` script runs: the target checks first (local-only), then the full emulator suite, as `emulator` boots it. Aliases `start`, `--dev`. REFUSED on a `projectType: 'custom'` backend, whose `start` is its own server |
| `serve` | Local Firebase serve (with auto Stripe webhook forwarding if keys set). A taken port bumps, `--port` pins. Firebase puts the functions on the port after hosting's, so the two are picked and kept as a pair. A port lost while it starts ends the command with exit code 1, naming it, and hosting never takes 5001 ([config.md](../shared/config.md#port-auto-allocation-n7)) |
| `watch` | Auto-reload functions on file change |
| `deploy` | Dispatch the brand's `deploy.yml` so the RUNNER deploys Cloud Functions to Firebase ([#872](https://github.com/omegajs-dev/omega/issues/872)); `--direct` runs that same deploy from this machine, which is what the runner itself invokes. `--dry-run` prints the plan on either path, `--no-secrets` skips the precheck that publishes this target's secrets. REFUSED on a `projectType: 'custom'` target; see [Custom-server mode](#custom-server-mode--projecttype-custom-584) |
| `test` | Run the TARGET CHECKS (config validation, doc/script defaults, the Firestore index files, the audit half of the retired `setup`, [#675](https://github.com/omegajs-dev/omega/issues/675)), then the target's own suites on the kit's runner against an emulator, or with none on a custom-server backend. The checks are local-only, as under `dev`: none reads or writes the live project ([test-framework.md](test-framework.md#the-seed-guard)). A run that starts its OWN emulator tears the whole stack down: the emulator AND the kit's runner, which a directed signal never reaches on its own, on the same three signals `emulator` does, a stop while that emulator still boots included. One ask, however many copies of it arrive, tears down once; a second ask ends the run at once ([#722](https://github.com/omegajs-dev/omega/issues/722)) |
| `update` | Dependency freshness report (installed/wanted/latest + patch/minor/major, a release your own npm would refuse as too new QUARANTINED); a bare run installs the safe set, `--dry-run` names what it would install, `--major` explicit. Aliases: `-u`, `--update` (the same short flags every sibling framework spells, [#81](https://github.com/omegajs-dev/omega/issues/81)). See docs/shared/updates.md in the Omega repo |
| `mcp` | Start the stdio MCP server (for Claude Code / Claude Desktop). Supports `--token <key>` for user-level connections |
| `firestore:get/set/query/delete` | Direct Firestore reads/writes from the terminal (emulator unless `--production`) |
| `auth:get/list/delete/set-claims` | Manage Auth users from the terminal (emulator unless `--production`). `auth:delete` goes through the backend and [its checks](personal-data.md#when-an-account-may-end) |
| `auth:token` | Mint a custom token + one-click sign-in URL (QA "log in as anyone"; emulator by default, `--production` explicit) |
| `logs:read` / `logs:tail` | Cloud Function logs from Google Cloud Logging |
| `stripe` | Standalone Stripe CLI webhook forwarding |
| `indexes` | Sync deployed Firestore indexes into `firestore.indexes.json` (aliases `indexes:get`, `firestore:indexes:get`) |
| `migrate:rules` | The frozen one-time move of a legacy `firestore.rules` onto the compiled model, run ALONE: it changes what the live project enforces ([#522](https://github.com/omegajs-dev/omega/issues/522)). No check converts or repoints. Helpers: `src/cli/utils/rules-migration.js`. Alias `migrate:firestore-rules` |
| `migrate:markers` | The frozen one-time conversion of the PRE-FAMILY marker formats a tree carried over from BEM still holds (the `{{ backend-manager }}` placeholder, the `# BEM>>>` `.gitignore` block, the `///---backend-manager---///` rules block, and its `///---omega---///` flavor) onto the family grammar. Run ALONE, before any other verb: every other verb speaks only the family and recognizes none of those shapes ([#40](https://github.com/omegajs-dev/omega/issues/40)). The next verb then brings the rules in a re-cut `database.rules.json` block to today's |
| `clean` | Empty `dist/`, the build output, and touch nothing else. A fresh install is `npm ci` at the project's root |
| `version` | Print @omega.js/backend version |
| `help` | Print the command listing (also `-h`/`--help`); bare `omega` prints it too (nothing claims the default slot since `setup` was retired), unknown commands print the listing and exit 1. The listing is GENERATED from the same command table the dispatcher reads (`src/cli/command-table.js`) — it cannot drift from what actually dispatches |

**The ported-project report is a leg of the brand root's `omega migrate`** ([#600](https://github.com/omegajs-dev/omega/issues/600), [#885](https://github.com/omegajs-dev/omega/issues/885)): this CLI carries no `migrate`. `npx omega migrate --target=<name>` at the brand root runs `@omega.js/backend/migrate` in-process (an exports entry beside `./ensure-target`), which names every bare `require()` or `import` under `src/` of a package this target's own package.json does not declare, file:line with the fix. BEM's FLAT install answered such a require and OMEGA's resolves it only by HOISTING, and the ones that carry it are LAZY (inside the handler), so the module loads fine and the route 500s on the first real request. REPORT ONLY, `--execute` included: which version a brand wants is the brand's call. The scan is devkit's `src/bare-requires.js`, the same one the web leg runs, so the two frameworks cannot answer differently; a backend has no bundler, so it excludes no aliases. The one-time CONVERSIONS stay run-alone verbs of this CLI (`migrate:rules`, `migrate:markers`), reached with `--target=`.

#### The deploy precheck

- The steps before a deploy starts its run on GitHub, in order ([#872](https://github.com/omegajs-dev/omega/issues/872)). `--no-secrets` skips them all:

| Step | What it does | When it fails |
|---|---|---|
| `omega-release` | One line when `omega update` would find a newer omega. It installs nothing ([updates.md](../shared/updates.md)) | A warning |
| `verify-deploy-roles` | Reads the rights of the account that deploys, [below](#the-deploy-workflow) | A warning |
| `push-secrets` | Sends this target's keys to the brand's repo on GitHub, as Actions secrets | The deploy stops ([#891](https://github.com/omegajs-dev/omega/issues/891)) |
| `stale-secrets` | Deletes each Actions secret there that omega sends for no target ([the rule](../shared/deploys.md#what-github-keeps-of-your-keys)) | A warning |

- What `push-secrets` sends is the env schema's backend set, valued from the composed target env (company ← brand ← target, files only), each key under its name in the brand's `.env`: `GOOGLE_ANALYTICS_SECRET_BACKEND`, never the short name the code reads.
- With it goes `OMEGA_SERVICE_ACCOUNT_JSON`, the bytes of the key file in the brand's `.omega/secrets/`.
- `OMEGA_LICENSE_KEY` goes along as a `ci` delivery: the license check runs where the deploy runs. The workflow's writer takes the `env` deliveries only, so the key reaches the deploy process and never the upload's own `.env`.

#### What a deploy of functions checks first

- Every deploy of functions checks these before it builds or sends anything, on a laptop and on GitHub alike.
- **No function on Cloud Functions v1 stands where it would write.** Google refuses to move a function to v2 under its own name.
  - The deploy asks Firebase for the project's functions. On a v1 one of omega's (`omega_...`), or one `src/index.js` registers as `omega.functions.<name>`, it stops with exit 1 and prints the command that deletes it. omega never deletes one itself.
  - Any other name may stay beside omega's. With `--only functions:<name>` it looks at that one alone.
  - A list that cannot be read costs one line, and the deploy goes on.
- **The key is there.** The functions run as the account `service-account.json` names, so a deploy with no key stops and names `npx omega manage --service=cloud`.
- **A rule clears the project's old images.** With none the deploy stops, builds nothing and names `npx omega manage --service=cloud`, which [makes the store and its rule](../manager/cloud.md#the-store-of-the-functions-images). The Firebase CLI would end in failure otherwise, with the functions live already.
  - The deploy only reads the store. One that cannot be read costs one line, and the deploy goes on.
- The Firebase CLI itself opens each web function to the web.

#### A first deploy that Google is not ready for

- On a new project the role of Google's Eventarc account takes some minutes to spread. Until then Google refuses every function that reacts to an event, a sign-up or a payment say.
- **The deploy then waits and goes on by itself.** When each function that failed failed on that refusal, it says so, waits a minute and runs the same `firebase deploy` again, up to ten times. What is live stays live.
- Any other failure ends it at once, one beside this one too. After ten tries it ends with 1 and names `npx omega manage --service=cloud`.
- A stop during the wait starts no further try.
- GitHub's job may take 60 minutes, so ten tries fit.

#### The deploy workflow

- The backend deploys through a workflow like every other target ([#872](https://github.com/omegajs-dev/omega/issues/872)).
- Its template is `src/defaults/.github/workflows/deploy.yml`, composed into the brand root as `backend-deploy.yml` by the same `composeTargetWorkflows` the other three ride, on `workflow_dispatch` alone ([#923](https://github.com/omegajs-dev/omega/issues/923)).
- `npx omega deploy --target=backend` starts that run. The runner's job, in order:
  1. checkout (depth 1, nothing here reads git history), setup-node and the firewall;
  2. `sfw npm ci`, the brand lockfile as pushed ([#938](https://github.com/omegajs-dev/omega/issues/938));
  3. the target's `.env`, written by a node one-liner from the generated `{{ envFileKeys }}` list, through `@omega.js/config`'s own `serializeEnv`. No shell touches a secret, so a value with a newline can neither split a line nor add a key;
  4. `service-account.json`, from `OMEGA_SERVICE_ACCOUNT_JSON`;
  5. the Firebase CLI through the firewall (`sfw npm install -g firebase-tools@15`), since the verb calls a global `firebase` and a runner starts without it;
  6. the framework's own bin file with `deploy --direct`, and `GOOGLE_APPLICATION_CREDENTIALS` naming that key.
- No step runs `npx`, the version-log step included ([#877](https://github.com/omegajs-dev/omega/issues/877)): where the shared bin was never linked, a bare `npx omega` fetches a stranger's package and runs it with the secrets in its env.
- The job sets no `NODE_ENV`, since `NODE_ENV=production` makes npm skip every devDependency the brand declares. Its install names only this target's workspace ([deploys.md](../shared/deploys.md)).
- `.firebaserc` is gitignored and never travels. `ensureTarget` writes it on the runner from the resolved `cloud.config.projectId`.
- `--direct` is the deploy itself, from your computer or from that runner: the checks above, the pack step, `firebase deploy`. The brand-root fan-out and `omega pipeline` pass it on. The lane, the secrets and the pack step: [deploys.md](../shared/deploys.md).
- A backend that sends to a phone app gets its [push key](../manager/certificates.md#who-gets-the-key) at each build and each deploy. A deploy, `--direct` too, stops when nobody holds the key or a typed value is none.

- **On a laptop the Firebase CLI and Java are machine tools**, listed once in devkit's `machine-tools.js`. The setup checks read the list, and `emulator`, the emulator test lane and `deploy --direct` refuse with its one line (the tool, the target, the install command) when theirs is missing.
  - A `firebase` older than 15.34.1 counts as missing, and the line names both versions: an older one sends no event for a new account on the emulator, so that account would get no record and no error.

- **The runner's credential needs more roles than a laptop's** ([#878](https://github.com/omegajs-dev/omega/issues/878)).
- A run on GitHub deploys as the project's Firebase Admin account, whose key the brand publishes as `OMEGA_SERVICE_ACCOUNT_JSON`. Your own login is the project's owner, which hides every gap. The functions then run as that account too.
- `npx omega manage` grants it what it needs, reading first, so a project that has it all is written nothing. The lists, and why each role is there: [manager/cloud.md](../manager/cloud.md#the-rights-a-functions-deploy-needs).
- A functions deploy acts as other accounts: as itself, as the compute account and, where the project has one, as the App Engine account. `roles/iam.serviceAccountUser` counts only on each of those accounts' OWN policy, never on the project's. Without it a run ends in `Missing permissions required for functions deploy`.
- The `verify-deploy-roles` precheck step reads those policies through `gcloud` before the deploy starts, and names a missing grant with the exact command.
- It is soft, like most precheck steps: a laptop with no `gcloud`, or a brand with no key yet, reports that it could not check.

- **The target checks and the rules files**: they seed the brand's `firestore.rules` source when it is missing or empty, and never rewrite one with content.
  - A `firebase.json` naming any rules file but `dist/firestore.rules` stops the run with exit 1 ([Firestore rules: compiled, not managed](#firestore-rules-compiled-not-managed)).
  - So does a `database.rules.json` with no omega block, or with one of the block's names twice. The block itself is the scaffold's to write ([Realtime Database rules](#realtime-database-rules-omegas-block)).
  - The `(vX.Y.Z)` stamp in that block's first line, and in the compiled firestore artifact's header, is `RULES_VERSION`: a rules SCHEMA version that bumps only when generated rule semantics change, never the package version. Its one home is `src/cli/utils/compile-rules.js`.

## Firestore rules: compiled, not managed

A brand's `firestore.rules` is **source**, not a file the framework rewrites ([#255](https://github.com/omegajs-dev/omega/issues/255)). Firestore ORs `allow` across sibling match blocks, so a brand's own `match /users/{uid}` can only ever WIDEN access — under the old managed-marker-block model a brand had no way to protect a field of its own, and hand-edits to the managed block were wiped on the next run.

```
firestore.rules                                  ← the brand's, pure rules language
+ @omega.js/backend/templates/firestore.framework.rules   ← ships inside the package
= dist/firestore.rules                           ← GENERATED, what firebase.json points at
```

- **Where it happens**: `stageFunctions()` (`src/cli/utils/stage-functions.js`) compiles on every stage, so `omega build`, emulator/serve boot, `omega test` and `omega deploy` all read a current artifact — and the stage watch treats `firestore.rules` as a stage input, so editing it hot-reloads the running emulator. The compiled artifact opens with a header naming BOTH sources and forbidding edits.
- **`firebase.json`** points `firestore.rules` at `dist/firestore.rules` for the emulator AND `firebase deploy`. A build that finds a stale target reports it loudly.
- **Merge-by-match is how a brand TIGHTENS** ([#353](https://github.com/omegajs-dev/omega/issues/353)). Both halves land in one `match /databases/{database}/documents` scope, so functions resolve across the seam in both directions and brand rules call framework helpers (`isUser`, `isAdmin`, `getExistingData`, `isWritingAny`, …). A brand match block whose path CANONICALIZES to a framework block's (wildcard names normalized, the brand's variable renamed to the framework's inside the fold-in) is merged into it:

  ```
  yours       match /users/{userId} { allow create, update: if !isWritingAny(['xp']) && isEmailVerified(); }
  framework   match /users/{uid}    { allow create, update: if isUser(uid) && !isWritingFrameworkField(); }
  compiled    match /users/{uid}    { allow create, update: if isUser(uid) && !isWritingFrameworkField() && (!isWritingAny(['xp']) && isEmailVerified()); }
  ```

  An op BOTH blocks declare gets the brand condition parenthesized and ANDed on (a framework statement listing several ops splits only as far as it must). An op only the BRAND declares appends verbatim — that op widens, exactly as a sibling block always did. Nested matches and functions inside the brand block splice in. A path the framework never declares passes through untouched.
- **The documented limit**: ops pair by NAME, so a brand `allow create` beside the framework's `allow write` does not tighten it — Firestore ORs the two. The compiler REPORTS that case rather than letting it look like a tightening. Widening a framework-declared op from the brand file is not expressible.
- **What an admin's browser may do** stands in two blocks:
  - `match /{document=**}` lets an admin read every document, and allows no write. A brand's own `allow write` on that path opens nothing and closes nothing.
    - The build warns of it and names the next path. It warns of a brand's `create`, `update` or `delete` there the same way: each of those grants what it says, and closes nothing.
    - A `write` that asks for `isAdmin()` alone loses nothing, so the build says nothing.
  - `match /{collection}/{document=**}` lets an admin create, change and delete, with one exception: under `users`, no field [omega keeps](firestore.md#user-doc-keys-the-framework-owns) and no delete.
  - To let an admin's browser write nothing, give that second path a block of your own with `allow create, update, delete: if false;`. The backend is held to no rule and writes on.
- **The hooks are gone.** `protectedFields()` and `canWriteUser()` (the 0.36.0 model) retired with rules v3: no lint, no re-seed, no injection.
  - No check converts a source still carrying one; the frozen `migrate:rules` does, and a brand already on `dist/firestore.rules` converts by hand ([the register](../shared/breaking-changes.md#2026-12-19-omega-stops-reading-the-old-shapes-left-outside-migrate-1395)).
- **The framework helpers** (`templates/firestore.framework.rules` is the SSOT). The naming convention is the API: **`is*` is a predicate** about the caller or about this write (`isAuthenticated()`, `isUser(identity)`, `isOwner()`, `isAdmin()`, `isEmailVerified()`, `isWritingAny(fields)`, `isWritingField(field)`, `isCreatingField(field)`, `isUpdatingField(field)`, `isWritingFrameworkField()`), and **`get*` hands back a value** to compare against: `getAuthUid()`, `getAuthEmail()`, `getRoles()`, `getExistingData()`, `getIncomingData()`. Four things to know: `getRoles()` bills ONE document read per call and is the only helper that costs anything (so every `isAdmin()` costs one too), and on that same read [an account that is turned off](common-operations.md#an-account-that-is-turned-off) has no roles, so `isAdmin()` is false for it; `isEmailVerified()` reads the AUTH TOKEN (`request.auth.token.get('email_verified', false)`) and no stored field, so it is unforgeable, unbilled, and true on the caller's very first request; `isUser()`'s EMAIL arm requires that verified token (anyone can sign up claiming any address, so an unproven claim never matches an email-keyed doc) while its uid arm does not; and `isOwner()` reads the STORED `owner` once the document exists and the INCOMING one on a create, so an update can never hand ownership to whoever is writing. `getExistingData()` reads an ABSENT document as the empty map: `resource` is null on a create and reading through it errors, which denies the whole rule, so this is what makes every field helper mean the same thing on create and on update. Field lists are TOP-LEVEL: protecting `xp.total` means listing `'xp'`.
- **The framework's `match /users/{uid}` declares `read` and `create, update`, never `write`.** `allow write` covers delete too, and a delete carries no incoming data for the field guard to read — so an owner deleting their own user document used to be denied by an evaluation ERROR. With only those two ops named, no block allows a client to delete one, so the rule denies it. A brand tightening that block names the same ops (`allow write` beside it would widen, and the compiler says so).
- **Migration**: `npx omega migrate:rules --target=<name>` detects a legacy `// ========== OMEGA Rules (vX.Y.Z) ==========` block, extracts the non-managed region into the new source ONCE, and retargets `firebase.json`; a 0.36.0 hook-era file migrates the same way, once. It is a RUN-ALONE verb, never another verb's side effect ([#522](https://github.com/omegajs-dev/omega/issues/522)): while `firebase.json` still names the brand's own rules file, that brand deploys the legacy posture deliberately, and adopting the compiled artifact changes what the live project enforces (the framework half joins, and a legacy `allow write` becomes `allow create, update`: a client deleting its own user doc flips allowed → denied). The "firestore rules in JSON" check STOPS there: `omega test` and `omega dev` exit 1, name the value, and write nothing. Once `firebase.json` points at `dist/firestore.rules`, the checks only seed a missing or empty source and compile it.
- **`database.rules.json` keeps the marker model** ([below](#realtime-database-rules-omegas-block)) and `storage.rules` stays a copy-if-missing deny-all scaffold: SETTLED ([#351](https://github.com/omegajs-dev/omega/issues/351), 2026-08-18): neither has a framework half a brand needs to tighten, RTDB rules are a JSON tree with no function language to splice (the brand owns its sibling keys outright), and compiling either would add machinery with no merge semantics to buy. The three rules surfaces deliberately run three models.

See [docs/backend/cli-firestore-auth.md](cli-firestore-auth.md) and [docs/backend/cli-logs.md](cli-logs.md) for full flag references.

## Realtime Database rules: omega's block

- **`database.rules.json` is the brand's file with one block in it that is omega's**: the text from `// ========== OMEGA Rules (vX.Y.Z) ==========` to `// ========== End OMEGA Rules ==========`.
- **Every verb's scaffold brings the block to today's version**, a deploy's included, on your computer and on GitHub's. `ensureRealtimeRules()` in `src/cli/utils/realtime-rules.js` is the one place that writes it.
  - A block of another version is replaced whole, so a line typed inside it is gone. The rest of the file stays byte for byte.
  - A missing or empty file is written from `templates/database.rules.json`.
  - The verb prints a `Synced` or `Created` line naming the file. Commit it: the live project gets the rules at the brand's next backend deploy.
  - A custom-server backend has no such file.
- **A file with no block is left alone**, since only the brand can say where in it the block goes. Every verb warns, naming the file, a deploy ships it as it stands, and `omega test` and `omega dev` stop on it. Add the template's block, or delete the file so the next verb writes it.
- **The block holds one tree, `sessions`.** It keeps its records in rooms (`sessions/app/<id>`), one per device a user is signed in on. A brand's own app writes them. No page and no app of omega's does.
  - A signed-in user reads, creates, changes and deletes a record whose [`owner`](firestore.md#the-fields-every-document-shares) they are, by their uid, and no other.
  - A list is asked for by owner, on one room: `orderByChild('owner').equalTo(<own uid>)`. Any other list is refused.
  - A write leaves the user's own uid as `owner` in the record, or deletes it.
  - A record with no `owner`, or an empty one, is the backend's alone. omega's routes read and write the tree through the Admin SDK, which no rule stops.
  - The next user of a device cannot write over the last one's record. An app deletes its record before it signs its user out.
- **A brand's own rules go outside the block**, under any name but `sessions`: one file cannot hold a name twice.
  - A file that does names the rule on every verb, a deploy's included: `database.rules.json holds "sessions" twice, in omega's block and outside it, and Firebase refuses such a file`. `omega test` and `omega dev` stop on it, before the emulator that would refuse it.
  - omega changes nothing in the brand's part. Take your own rule out, or give it another name.
  - Realtime Database rules cascade, so a `.read: true` or `.write: true` at the top of `rules` opens omega's tree as well.
  - An agent may edit them too. In a brand, the [guard hook](../../agent-plugins/claude/README.md#the-guard-hook) refuses only an edit that touches the block.
  - An agent cannot add the block to a file that has none. It deletes the file, runs any verb, and puts the brand's own rules back outside the block.

## Dependency Resolution

- **Consumer code can use `omega.require(name)`** to load any @omega.js/backend dependency from @omega.js/backend's own module context. Consumer projects do NOT need to install @omega.js/backend's transitive deps directly.
- **No bundler hook is needed here (#87).** @omega.js/web gives consumers bare imports of framework-declared libraries through an esbuild resolve hook ([docs/devkit/index.md](../devkit/index.md) owns the declared-set reader behind it), and desktop and extension through the same hook. Backend functions are NOT bundled: they run under plain node resolution, and `omega.require(name)` resolves from @omega.js/backend's own module context, which already delivers the same guarantee: the framework's copy, one copy, from the framework's installation. A bare `require` or `import` of a framework dep the target never declared resolves only by hoisting.
- **The dependency nudge: declare it, or use `omega.require`.** Every verb's scaffold scans `src/` and prints one warning per `import` or `require` of a package the target's `package.json` never declared, at file:line: declare it and `import` it, or, for a package @omega.js/backend declares, load the framework's copy with `omega.require('<module>')` inside the handler body (a top-level `import` cannot reach it). Never an error, and a version the target declares itself wins. The one rule, every framework's door: [docs/shared/local-dev.md](../shared/local-dev.md#using-what-the-framework-depends-on).
- **Every verb aligns the peers.** After the scaffold, `firebase-admin` and `firebase-functions` are installed, or raised, to @omega.js/backend's `peerDependencies` range through devkit's `ensurePeerDependencies`, the step desktop and the extension run from their own scaffold; a satisfied target installs nothing.
- **@omega.js/client owns Firebase on the client side.** Consumer frontend code (web pages, extension popups and options, desktop renderers) NEVER imports Firebase directly: `firebase.firestore()` → `omega.firestore`, `firebase.auth()` → `omega.auth`. Backend code reads the Admin SDK as `omega.firebase.admin` (server-side is different).

## Development Workflow

- **🚫 NEVER use `npx omega ...` from the framework repo**: `npx omega` is for CONSUMER projects only (where the bin lives in the target's `node_modules/.bin/`). From the framework repo, use `npm test`, `npm run prepare`, etc. The `scripts` in `package.json` call `node bin/omega` directly. This applies to ALL four OMEGA frameworks (backend, web, extension, desktop).
- **🚫 NEVER run `npx omega serve` / `npx omega emulator` / `npm start`** (consumer projects): they're the user's long-running dev processes. Assume they're already running; if they aren't, **instruct the user to run them** rather than running them yourself (running them again kills theirs). To see output, **read the log files**: `logs/dev.log` for the CLI's own run, `dist/emulator.log` for the emulator's traffic, never tail/attach to the process. Running `npx omega test --target=<name>` is fine (it auto-starts its own emulator if needed).
- **Where the output logs live: two files per verb, one contains the other.** The CLI VERB tees its whole run to `<projectDir>/logs/`, the cross-framework lane every OMEGA target shares: `dev.log` (`npx omega serve` / `npx omega emulator`), `build.log` (`npx omega build`), `test.log` (`npx omega test --target=<name>`), and since the verb mirrors every child chunk, this file is a superset holding the firebase children's output too. The child-only view lives in `<projectDir>/dist/` (@omega.js/backend's deliberate exception): `emulator.log`, `dev.log`, plus `deploy.log` (`npx omega deploy`) and `production.log` (`npx omega logs`). Both truncate per launch; the sweep at every verb start clears ours and never touches [firebase-tools' debug logs](logging.md#the-debug-logs-of-firebase-tools), `logs/firebase-debug.log` and the emulators' own at the target's root. Full table and mechanism: [docs/shared/logging.md](../shared/logging.md); backend specifics: [docs/backend/logging.md](logging.md).
- **A credential never rides a log line, and no normal line names a person.** The rule is [shared/logging.md § PII and secrets](../shared/logging.md#pii-and-secrets); `src/omega/helpers/log-redaction.js` holds it for the lines every request writes: the request, its headers, the settings, the user, the answer.
  - **A credential** is found at any depth, its key matched in small letters without `-` and `_`: every name ending in `token`, `secret`, `password`, `privatekey` or `apikey`, plus `sessionCookie` and `key`. A text logs as `***<last 4> (<n> chars)`, anything else as `***(redacted object)`, and a null, a boolean or a number passes.
  - **A text of your own line** goes through `redactTextForLog(text)`, which hides an address and a credential in a web address. `keyNames(object)` names an object's fields and no value. `shownToken(token)` names a device by the last eight characters of its push token.
- **If the user reports an error**, check the emulator/test output for the root cause before guessing.
- **Live-test UI changes via CDP.** When working on admin dashboards or browser-facing endpoints, use the `chrome-devtools` MCP tools (screenshots, click, evaluate JS, console logs) to verify the change works in the running browser: your session auto-launches its own private Chrome on the first tool call (no setup, no ports). See [docs/backend/cdp-debugging.md](cdp-debugging.md) and [the router's upstreams](../mcp-router/index.md#bundled-upstreams).

## Supply-Chain Security

- Every install omega runs on a computer goes through ONE helper, `@omega.js/devkit/safe-install`: npu where it is found, which runs Socket Firewall (`sfw`) and a wait of its own, else `sfw`, else plain npm with one warning ([updates.md](../shared/updates.md#your-npm-decides-the-wait)).
- In a backend that is `omega update` and the alignment of the peers, which every verb runs.
- The firewall blocks a package known to be harmful before it reaches the disk, and the install fails.
- CI workflows get the firewall from Socket's own GitHub Action (`SocketDev/action`, firewall mode, pinned; it downloads the binary with the job's token and caches it, so a hosted runner's shared anonymous API quota never fails the step, [#871](https://github.com/omegajs-dev/omega/issues/871)) and run `sfw npm ci`, the one install step every lane shares ([#938](https://github.com/omegajs-dev/omega/issues/938)). The template carries only the `{{ installFirewall }}` token; the composer renders the step, once, from devkit's one pinned constant ([#872](https://github.com/omegajs-dev/omega/issues/872)). Non-critical CVEs and quality warnings pass through.

## File Conventions

- **CommonJS** for the framework and every helper module; every handler file (route, schema, event, cron job, auth hook, consumer `mcp.js`) is an **ES module** with one `export default`. `prepare-package` copies `src/` → `dist/` 1:1 (no transforms).
- **`fs-jetpack`** over `fs` / `fs-extra` for file operations.
- One `module.exports = ...` per CommonJS file, one `export default` per handler.
- **Short-circuit early returns** rather than nested ifs.
- **Logical operators at the start of continuation lines** (`|| condB` on a new line, not `condA ||` trailing).
- **Firestore shorthand**: `admin.firestore().doc('users/abc123')` (path string) rather than `.collection('users').doc('abc123')`.
- **Template strings for requires**: `` require(`${functionsDir}/node_modules/@omega.js/backend`) `` rather than string concat.
- **No backwards compatibility** unless explicitly requested.
- **Routes receive whitespace-trimmed data; HTML is preserved.** A field declared `trim: false` keeps its text as it was sent. Sanitize at the HTML-insertion site via `utilities.sanitize()`. Opt into the pipeline's HTML strip per route with `{ sanitize: true }`. See [docs/backend/sanitization.md](sanitization.md).
- **Match schema names to route names** — if route is `myEndpoint`, schema is `myEndpoint`.
- **Always use `ctx.respond()` for responses** — do NOT use `res.send()` directly.
- **Always use `omega.getApiUrl()` for the API URL**, never the cached `omega.project.apiUrl` property. The getter is the SSOT and auto-resolves to the local emulator in dev AND test (and production otherwise), so it's safe everywhere without an argument. See [docs/backend/environment-detection.md](environment-detection.md).
- **Add Firestore composite indexes** for any compound query (`where` + `orderBy`, or multiple `where`s) to `src/cli/commands/setup-tests/helpers/required-indexes.js` (the SSOT). Without the index, queries crash with `FAILED_PRECONDITION` in production.
- **`metadata.created.timestampUNIX` is the newest-first order key on every listing**, a whole-seconds number, so two records created inside the same second have no defined order.

See [docs/backend/code-patterns.md](code-patterns.md) for code-pattern detail, [docs/backend/common-mistakes.md](common-mistakes.md) for the full anti-pattern checklist, and [docs/backend/file-naming.md](file-naming.md) for the naming table (routes / schemas / API commands / events / cron jobs / hooks).

## Doc-update parity

Whenever you make a behavioral change (new command, new flag, new pattern, removed feature), update:

1. **`README.md`** — user-facing summary
2. **`docs/backend/index.md`** (this file) — architecture overview, one paragraph or cross-link
3. **`docs/backend/<topic>.md`** — the meat. If a topic doesn't have a doc yet, create one.
4. **`CHANGELOG.md`** — if the project keeps one

Don't ship behavioral changes with stale docs. Validate first, then document — write docs that describe shipped reality, not intentions.

**The four framework guides are structurally MIRRORED.** [docs/web/index.md](../web/index.md), [docs/backend/index.md](../backend/index.md), [docs/desktop/index.md](../desktop/index.md), and [docs/extension/index.md](../extension/index.md) keep the same section skeleton in the same order. Never add, rename, or reorder a section in one without making the SAME change in the others in the same pass.

## Documentation

Deep references live in `docs/backend/`, beside this guide. **Whenever you make a behavioral change, update both this overview AND the relevant `docs/backend/*.md` deep reference.**

### Architecture & Conventions

- [docs/backend/architecture.md](architecture.md): the `Omega` instance, `Context`, dual-mode (firebase/custom), the services
- [docs/backend/directory-structure.md](directory-structure.md) — @omega.js/backend library + consumer project layouts
- [docs/backend/build-system.md](build-system.md) — no consumer build (deliberate outlier), framework prepare-package, deploy pipeline
- [docs/backend/code-patterns.md](code-patterns.md) — short-circuit returns, logical operators on new lines, Firestore shorthand, template-string requires, fs-jetpack preference
- [docs/backend/file-naming.md](file-naming.md) — naming table for routes, schemas, API commands, events, cron jobs, hooks
- [docs/backend/common-mistakes.md](common-mistakes.md): anti-pattern checklist (don't modify framework internals, always await, one `ctx.usage.consume()` call counts, etc.)
- [docs/backend/audit.md](audit.md) — full-audit check catalog (U-xx universal / @omega.js/backend-xx / F-xx IDs with severity + scope), protocol + fix loop
- [docs/backend/cdp-debugging.md](cdp-debugging.md) — launching a controllable Chrome (CDP) to verify the frontend against your routes (network payloads, auth'd flows via the persistent agent profile)
- [docs/backend/key-files.md](key-files.md): quick lookup for the most-touched files (the instance, `Context`, the pipeline, services, auth events, cron, payment providers, CLI commands)
- [docs/backend/cli-output.md](cli-output.md) — shared CLI styling module (`src/cli/utils/ui.js`): OMEGA-style banner/dividers/sections/status symbols + the `Summary` block (pass/warn/fail); setup check return types (`true`/`false`/`Error`/`'warn'`); used by the target checks, adoptable by other commands
- [docs/backend/environment-detection.md](environment-detection.md): `getEnvironment()` returns `'development' | 'testing' | 'production'` (mutually exclusive); gate side effects on the INTENTIONAL check (`isProduction()` for prod-only, `isDevelopment() || isTesting()` for local-or-test), never `!isDevelopment()`. Plus the URL helper convention (always `omega.getApiUrl()`: it resolves local in dev and test; never read `project.apiUrl`)
- [docs/backend/response-headers.md](response-headers.md) — automatic `omega-properties` header

### Building Routes & Components

- [docs/backend/routes.md](routes.md): recipes for routes (the `{ ctx, omega, user, data, usage, analytics }` handler, how a route is named, lists with pages, ownership checks, the table of omega's records, firebase.json rewrites and ordering, the `src/index.js` entry, `omega.routes.run()` and the pipeline options), event handlers and `omega.events.run()`, cron jobs
- [docs/backend/schemas.md](schemas.md): the one schema system: a function of the request returning a plain declaration, the full example, the three split kinds, the field vocabulary, ID generation and `path` ids, the required-vs-default footgun
- [docs/backend/firestore.md](firestore.md): path style, NO subcollections, the fields every document shares and what holds a brand to them, batch reads (~500 cursor pagination), `metadata.{created,updated}` timestamps, response format + redaction, the raw database routes
- [docs/backend/migration.md](migration.md): legacy-project migration: runtime config → top-level env vars, config reads → `process.env.*`, constructor routes and tiered schemas → the current format
- [docs/backend/sanitization.md](sanitization.md): the pipeline's trim-only default and a field's way out of it (`trim: false`); opt-in HTML strip (`{ sanitize: true }`) with per-field opt-out (`sanitize: false`); manual `utilities.sanitize()` for HTML-insertion sites
- [docs/backend/background-jobs.md](background-jobs.md): work that takes longer than the 60 seconds of a request: the job's file in `src/jobs/`, its start from a page or a route, its parts while it works, its ends, its files, `omega.jobs` on the page, a job in a test
- [docs/backend/personal-data.md](personal-data.md): what a person can get and what goes with their account, how a brand's own collection joins in and what an exception says (`keep`, `remove`, `download`), how the deletion runs and is started again, how the copy is made, kept and handed out
- [docs/backend/auth-hooks.md](auth-hooks.md): the steps of a sign-up, and the consumer hooks `before-create`/`before-signin`/`on-create`/`on-signup`/`on-delete`
- [docs/backend/common-operations.md](common-operations.md): inside-the-handler patterns: authenticate, an account's record, making an account from code, reading one or listing them, changing one's plan, roles or sign-in, deleting one, read/write Firestore, error handling, send response

### Built-in Routes

- [docs/backend/verts.md](verts.md) — house verts module (adblock-safe ad system): `verts` collection, public `GET /omega/verts/serve` (self-contained HTML unit, 204 no-fill) + fail-closed `GET /omega/verts/redirect`, admin CRUD, in-memory inventory cache (~5 min TTL), contextual targeting × weight selection
- [docs/backend/connections.md](connections.md): user connections (`/user/connections`): the stored record and its `type` ([#788](https://github.com/omegajs-dev/omega/issues/788)), the refusal of a provider that is not enabled, the two things a provider adds (a `src/connections/<name>.js` module the lane loads before its own, the two `CONNECTIONS_<PROVIDER>_*` env keys), `pkce: 'S256'` as a declaration, the ONE context every step takes and the `authorize`/`exchange`/`identity`/`refresh`/`revoke`/`status` table, the route-owned identity uniqueness and the config-defaults card rule ([#793](https://github.com/omegajs-dev/omega/issues/793)), whose card keys `packages/config/test/load/defaults.test.js` pins to the packaged provider files, one card per `providers/<name>.js` ([#1012](https://github.com/omegajs-dev/omega/issues/1012)), and how another target reads or refreshes the token ([#771](https://github.com/omegajs-dev/omega/issues/771)): plus the cross-instance refresh lease and the `{ success, token }` answer ([#783](https://github.com/omegajs-dev/omega/issues/783)) and the public client that sends no `client_secret` ([#785](https://github.com/omegajs-dev/omega/issues/785))
- [docs/backend/admin-post-route.md](admin-post-route.md): `GET/POST/PUT/DELETE /admin/posts`, blog posts listed, created, edited and deleted via GitHub, and `/admin/repo/content` for one file of a website (image extraction + resize at ingest + `@post/` rewriting). Also the publish target for the Ghostii article engine (`libraries/content/ghostii.js`). Every CMS route that touches repo content (`/admin/posts`, `/admin/repo/content`, `/content/posts`) takes a `target` naming the web target ([#887](https://github.com/omegajs-dev/omega/issues/887)): optional for a brand with one web target, REQUIRED when it runs several (a missing or unknown name answers 400 with the declared list), and the commit path is `targetPath(config, target)` plus the site-relative path (`targets/<name>/src/_posts/...`), never composed by hand.
- [docs/backend/payment-system.md](payment-system.md): full payment pipeline: Intent → Webhook → On-Write → Transition; subscription model, statuses, the `User` getters (`plan`, `active`, `trialing`), transition handlers, the provider capability registry (one descriptor per provider, the one home of what each can do), provider interface (Stripe, PayPal, Chargebee, Coinbase Commerce for crypto one-time purchases, test), webhook verification (the shared `?key=` param, the one check), product config, test provider
- [docs/backend/paypal-sandbox-qa.md](paypal-sandbox-qa.md) — the live PayPal sandbox QA drive: standing fixtures (creds, webhook, the trial-free `proof-press` product — listed on /pricing on purpose, the hand-made sandbox buyer — PayPal has no account-creation API), the subscription sale → refund sequence, and the gotchas
- [docs/backend/marketing-campaigns.md](marketing-campaigns.md): campaign CRUD routes, recurring campaigns, generator pipeline (newsletter), newsletter-driven blog article (`content.article.enabled`), template-owned schemas, asset hosting
- [docs/backend/consent.md](consent.md): marketing consent capture: canonical `consent.{legal,marketing}` user-doc shape, signup-form capture, account-page toggle, HMAC unsub link (cross-provider unsub + re-add on resubscribe), admin contact-DELETE revoke mirror, SendGrid+Beehiiv webhook receivers, parent forwarder (`/marketing/webhook/forward`), library-level consent gate in `email.add()`/`email.sync()` (revoked-only skip), the users migration
- [docs/backend/mcp.md](mcp.md): Model Context Protocol server: 33 tools with role-based scoping (29 admin / 2 user / 2 public), tool annotations (title, read/write hints), OAuth 2.1 with PKCE + dynamic client registration + consumer website sign-in, consumer MCP tools (`src/mcp.js`), HTTPS local dev (mkcert), Claude Desktop/Chat/Code configuration

### Subsystems & Libraries

- [docs/backend/ghostii.md](ghostii.md) — Blog auto-publisher (Ghostii provider): source types (`$brand` / `$feed:` / `$parent` / URL / text), provider-based architecture, per-entry API overrides, RSS/Atom feed parser, unified `content-sources` Firestore tracking, `sourceContent` pass-through to Ghostii API
- [docs/backend/email-system.md](email-system.md): unified MJML email rendering pipeline: shared preparation (`prepare.js`), composable template system (`base.js` blocks), the email templates (card, plain, order, feedback), no SendGrid dynamic templates: everything rendered server-side
- [docs/backend/usage-rate-limiting.md](usage-rate-limiting.md) — the counted-feature gate ([#647](https://github.com/omegajs-dev/omega/issues/647)): ONE call, `await ctx.usage.consume('<feature>')`, checks both counters (month and the day's share of it), refuses with a 429 naming which one hit, else counts and writes. What a feature IS lives once in the top-level `features` catalog and each product names only its VALUE; per-user overrides on the user doc win over the plan's number; mirrors are declared in the catalog, not at the call site; anonymous counting is explicit (`usage.forKey(ip)`); `usage.forUser(uid)` counts against a named account; init is lazy, so a route that never counts pays nothing
- [docs/backend/ai-library.md](ai-library.md): `omega.ai` / `ctx.ai`, the unified entry for OpenAI and Anthropic (text via `.request()`, whole or in parts with `onPart`, images via `.image()` → `gpt-image-2`)
- [docs/backend/marketing-fields.md](marketing-fields.md) — adding custom fields to SendGrid + Beehiiv via the @omega.js/backend/OMEGA SSOT pair
- [docs/backend/stripe-webhook-forwarding.md](stripe-webhook-forwarding.md) — auto-started Stripe CLI forwarding for local dev, and the shared key the forwarded deliveries carry

### Testing & CLI

- [docs/backend/test-framework.md](test-framework.md): running, filtering, log files, the shape of a suite, the `emulator()` helpers, checks, auth levels. **NEVER mock: test against the real emulator.** No mock instance, mock admin, fake `firestore` or stubbed `ctx`: `await emulator()` answers the real `omega`, `ctx`, `firestore`, `http` and `accounts`; use them. Pure functions (zero I/O) are the only thing you call directly; anything touching Firestore runs for real. A normal run never calls a real external service (OpenAI/PayPal/GitHub/SendGrid/Stripe): the case gives its answer, or skips. `--extended` calls the real one ([Allowed stand-ins](../shared/testing.md#allowed-stand-ins)); its env form is `TEST_EXTENDED_MODE=true` (shared, unprefixed across all four frameworks; propagates to BOTH the suites and the emulator), and anything an extended test creates externally must be cleaned up by the test. A live GitHub case writes to the live test repo alone, which each case clears before it writes, so nothing is deleted at the end. **Each test file registers its cases with `describe` and `test` from `@omega.js/backend/test`, which it requires at its top, and checks with `node:assert/strict`. A case's own tools are Node's (`t.skip`, `t.after`, `t.waitFor`), a once-per-file setup is a `before` hook, and a flow of dependent steps wraps each case with `steps()`. Split tests one-file-per-concern under `test/<area>/`, never one giant `test/test.js`.** **All cleanup runs at the START of every run, never at the end**: the runner flushes the ENTIRE emulator Firestore before every run, so there's nothing to register; seed any needed fixtures in `test/_init.js`'s `setup()`, and never add a trailing cleanup step. Marketing providers (SendGrid/Beehiiv) don't need a special exception: `_test.*` emails are blocked at the validation layer so test signups never reach providers. The `_test.allow_*` carve-out exists only for the live-provider lifecycle test (`test/email/marketing/consent-lifecycle.test.js`), which manages its own teardown.
- [docs/backend/test-boot-layer.md](test-boot-layer.md): the `boot/` smoke layer: framework self-test from the repo via the bundled fixture project + `OMEGA_TEST_BOOT_PROJECT` (the backend's analog of the extension's and web's `*_TEST_BOOT_PROJECT`)
- [docs/backend/cli-firestore-auth.md](cli-firestore-auth.md) — `npx omega firestore:*` and `auth:*` commands, shared flags, examples
- [docs/backend/cli-logs.md](cli-logs.md) — `npx omega logs:read` / `logs:tail` with full flag reference and built-in Cloud Function names
- [docs/backend/logging.md](logging.md) — `dist/*.log` file table (the `dist/` location exception), `production.log`, where firebase-tools keeps its debug logs
