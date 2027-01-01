# Testing

## The layered mantra (ratified 2026-07-28, #46)

**Every behavior is proven at the LOWEST layer that can prove it, and the shape is MIRRORED across all frameworks.** This is standing doctrine — it governs every future test, and existing tests that violate it get healed, not grandfathered.

1. **Unit** — a single function or module, in isolation, inside its own package. If a unit test can prove it, nothing above may be the only proof.
2. **Integration** — a whole system inside ONE package, real wiring, no mocks of the package's own code (the js_patterns rule: never mock what you can test real). What a test may replace is one list: [Allowed stand-ins](#allowed-stand-ins).
3. **End-to-end** — reserved for contracts that CROSS framework boundaries (client↔backend, desktop↔backend, brand↔brand, consumer↔monorepo). An e2e lane that only exercises one package's internals is mis-layered: push the assertion down.

Mirrored means: the same lanes, the same runner semantics, the same `test/` layout and naming, the same scope grammar (below) in every package. A test that exists in one framework's suite exists in its siblings' suites wherever the surface exists (the mirrored-implementation rule applied to test shape).

### Mirrored suite shape

Every package's suite wears the same clothes:

- **Top-level `test/`**: one directory at the package root, on every package. No `test/tests/`, no per-source-dir `__tests__`.
- **A package's suites sit in folders named for what they test**: `packages/<name>/test/<subject>/[<part>/[<smaller part>/]]<file>.test.js`.
  - **Broad first, narrow below.** A subject is a part of the product a developer would name, and a folder's name covers everything under it, so each level runs alone from the package's folder:
    - `npm test -- test/pages/*` runs every page, `npm test -- test/pages/account/*` the account page, `npm test -- test/pages/account/billing/*` its billing card.
    - `omega test` takes the same paths: `npx omega test ../../node_modules/@omega.js/web/test/pages/account/*` in a target.
  - **A folder holds at most 15 suites of its own.** Past that it splits into smaller parts. A folder is never made for one suite when a wider subject fits it, but a shared subject name (below) stands even for one: client's `analytics/`, devkit's `translate/`.
  - **A package of fewer than 10 suites stays flat**: analytics, monitoring and template-kit.
  - **A name drops what its folders already say**: `pages/account/billing/cancel-retention.test.js`, never `billing-cancel-retention.test.js`.
  - **One subject has one folder name in every package**: `commands` for the CLI verbs (`deploy`, `dev`, `build`, `migrate`, `test`, `install` under it), `config`, `auth`, `analytics`, `payments`, `email`, `translate`, `icons`, `runner`.
  - **A subject folder holds only suites and folders of suites**, since the shell hands `X/*` every entry in it. Helpers live in the package's `test/lib/` and fixtures in `test/fixtures/`, and neither holds a suite. A `_in-app/` folder at the `test/` root holds the suites the in-app runner's own tests start, never a plain run.
  - Desktop and extension keep one folder per layer first (`test/build/`, `test/main/`, ...), with the subjects below it; their harness (runners, fixture apps) stays framework source under `src/test/`.
  - Each framework's own top folders: [web](../web/test-framework.md#webs-own-suite), [backend](../backend/test-framework.md#test-locations), [desktop](../desktop/test-framework.md#where-suites-live), [extension](../extension/test-framework.md#where-suites-live).
  - `scripts/test-folders.test.js` holds every package to it. A brand's target keeps its own `test/` as its README says, outside this rule.
- **The shipped suites**: web, backend, desktop and extension each ship `test/` in their published package (`files`), so a brand runs the framework suites with no monorepo checkout (`--scope=framework`, below).
- **`*.test.js` filenames**: the suffix IS the discovery signal, everywhere, with no bare-`.js` fallback. The runner also skips a `_`-prefixed file or folder at any depth, which is how a brand's own `test/` may keep a helper beside a suite; inside a package a helper goes in `test/lib/` and a fixture in `test/fixtures/`.
- **The kit's runner** (`workkit-core`) runs the nine library packages (account, analytics, client, config, devkit, manager, mcp-router, monitoring, template-kit), the four frameworks, every brand target and `scripts/`; the kit's `docs/tests.md` is its contract.
  - Web's own `test` script is `workkit test test`: its `scaffold/` tree holds the `test/smoke.test.js` a web target runs, never web's own run. A web target's `omega test` builds, then starts the kit's runner in the target through `runScopes` in `@omega.js/devkit/test/run-kit` ([web/test-framework.md](../web/test-framework.md)).
  - A backend target's `omega test` boots or adopts the emulator and seeds it once, then starts the kit's runner through the same `runScopes`, one file at a time (`--pool=1`); a suite reaches the emulator through `emulator()` from `@omega.js/backend/test` ([backend/test-framework.md](../backend/test-framework.md#the-runner)).
  - A desktop or extension target's `omega test` does its once-per-run work (desktop stages and builds the boot app; extension finds the built extension) and writes it to the run's facts.
    - It then starts the kit's runner through the same `runScopes`, one file at a time (`--pool=1`): every in-app file launches its own app.
    - A case that runs inside the app is listed through `inApp(layer, [options], fn)` from the framework's door, and its check runs in Node ([desktop](../desktop/test-framework.md), [extension](../extension/test-framework.md)).
  - Backend's own `test` script runs the parse audit, then its `omega test` file: every own suite against the sandbox brand's backend target.
  - Desktop's and extension's run their `omega test` file the same way (`node dist/cli-run.js test`), every own suite against the framework's bundled fixture app.
  - Each library's `test` script is `workkit test` (client's builds its `dist/` first when that is behind, since some of its suites read it), and the root's own suites under `scripts/` and `test/e2e/` run in root `npm test` (`workkit test --pool=1`).
  - The runner runs each suite file in its own process, several at once.
  - A suite there is a CommonJS `*.test.js` that registers its cases with `describe` and `test`, taking them and the helpers from the door `@omega.js/devkit/test`, and checks with `node:assert/strict`, taken from Node itself (`const assert = require('node:assert/strict');`). A wait is the case's own `t.waitFor` (the kit's `docs/tests.md` § Node's own tools first).
  - What the door passes on and adds is in its row of [devkit/index.md](../devkit/index.md#test-modules-srctest). An ES suite (`*.test.mjs`) takes the same words by name, `import { describe, test } from` any door.
  - A suite never defines its own copy of what the kit's door or Node's runner already gives: a wait is `t.waitFor`, a temp folder `mkTmp`, a pid check `alive`, a case's environment `ownEnv` ([below](#a-tests-environment)). A line hand-copied across files becomes one shared helper every caller imports, such as devkit's `escapeRegex`.
    - A wait that may rightly run out, where "it never happened" is an answer, is the door's `happensWithin(t, look, options)`, which answers true or false.
    - A child run that must succeed is the door's `runOk(cmd, args, options)`, which answers its stdout.
    - A fixture tree of `{ relativePath: content }` files is the door's `writeTree(files, prefix)`, in a `mkTmp` folder.
  - A tool a suite runs is a machine prerequisite, declared with the kit's `needs`, which fails the file where the tool is missing (a cloud session skips the case instead). The devkit, backend and web suites need `mkcert`: their local HTTPS cases generate real certificates.
  - Inside a package, a run narrows by file (`npm test -- test/runtime/storage.test.js`), by folder (`npm test -- test/commands/deploy/*`), by quoted glob (`npm test -- "test/**/*-e2e.test.js"`) or by case name (`npm test -- --filter=<text>`).
  - A root suite narrows from the repo root with `npm test -- scripts/<file>.test.js` (or `test/e2e/<file>`): a run given a path starts no workspace package and records the root's proof.
  - **Every time limit is a timeout, in milliseconds.** A case gets the kit's `CASE_TIMEOUT` (120000) unless its own `timeout` option says otherwise, and a child run `SPAWN_TIMEOUT` (60000).
    - A hook or case that waits on a child has a limit past the child's own, so a slow child ends first and its output is in the failure. A suite's verb run is capped at `VERB_TIMEOUT`, and the hook or case awaiting it takes `VERB_CASE_TIMEOUT` ([their values](../devkit/index.md#test-modules-srctest)).
  - **No case passes or fails by how long something took**, since a busy machine makes everything slow. `scripts/clock-checks.test.js` catches the plain shapes, naming the line: an assertion handed the difference of two `Date.now()`, `performance.now()` or `hrtime` readings, or a reading compared with one moved on (`Date.now() < started + 2000`).
    - It follows a reading through the file's own variables, object literals and functions. It misses one that comes through another file, an array's `push` or printed text, and a subtraction made in the source under test: those are the reviewer's to see.
    - A date the code or a seed wrote, read against now, passes, and so does a `Date.now()` on the clock the case moves.
    - A case about a limit proves which one ended the wait: the message naming it, the signal that ended the child, or a process still alive when the answer came.
    - Where only time tells two ends apart, the case moves the clock itself (`t.mock.timers`, one millisecond short of the limit, then the last one), or hands the code its own limit or poll.
    - "It answered at once" is a race against one turn of the event loop (`setImmediate`), never a small number of milliseconds.
    - A wait loop's own limit and a time printed for a person stay.
  - **A file's own limit lives in the file.** A suite file gets the kit's `SUITE_TIMEOUT` (600000), and one that needs more states it with one `suiteTimeout(<ms>)` from the door, called by that name at the top level before any case, its argument a whole-number literal.
    - The runner reads the call from the file's text, so a name or a sum in it stops the run. `test/e2e/desktop-auth.serial.test.js` states `suiteTimeout(1_200_000)`, and `test/e2e/journey.serial.test.js` states `suiteTimeout(10_000_000)`, above the sum of its stages' limits.
    - `WORKKIT_SUITE_TIMEOUT=<ms>` sets the limit of every file that states none, for one run: `WORKKIT_SUITE_TIMEOUT=60000 npm test`. No script sets it.
- **The root's end-to-end files** (`test/e2e/*.serial.test.js`) and a brand's own `test/e2e/` suites are kit suites like any other. Each needs a developer machine's local stack, so each skips itself on a CI run and under `OMEGA_SKIP_E2E=1`, through the one rule `e2eSkipReason(env)` in `@omega.js/devkit/test/e2e-harness`, handed to its `describe`'s `skip`.
  - A brand's suite takes that rule, the harness and its cases from `@omega.js/manager/test`.
  - The root's run them one at a time, in the kit's serial tail (the `*.serial.test.js` name); a brand's run one at a time under the brand-root walk ([Brand root](#brand-root-cp94b)).
  - A case that may wait out a whole stack boot takes the harness's `E2E_CASE_TIMEOUT` as its `timeout`, unless the step it waits on has a named limit of its own. The root files' emulator boot case takes `EMULATOR_CASE_TIMEOUT` from `test/e2e/_emulator.js`, so the boot's own limit ends first and names its log.
    - The harness holds those too, beside it: `EMULATOR_READY_TIMEOUT`, `DEV_READY_TIMEOUT` and `E2E_BUILD_TIMEOUT` ([their values](../devkit/index.md#test-modules-srctest)). Journey's stages have theirs in `TIMEOUTS` of `@omega.js/devkit/test/journey-harness`.
  - A file whose cases are steps of one flow wraps each with `steps()`, so a failed step skips the rest; the user flows and plugin files run every case whatever the one before did.

- **Every framework scaffolds its targets' `test/`, in one shape** ([#818](https://github.com/omegajs-dev/omega/issues/818)), web, backend, desktop and extension alike:
  - `test/README.md`, naming that framework's layers and marker-merged from its one source on every verb ([agent-docs.md](agent-docs.md));
  - the `test/_init.js` lifecycle hook, copied once and the project's from then on, which every framework's test command reads through devkit's one loader (`@omega.js/devkit/test/init-hooks`).
  - Web's `build/` (config and the built `dist/`) and `pages/` (page modules) directories are a convention; its scaffold also writes `test/smoke.test.js` (one `smokeCases()` call), and its browser layer is the brand e2e lane below.

The always-wrong shapes — a `__tests__/` directory, a `*.spec.*` filename, `test/tests/` nesting — are bounced at write time by the omega plugin's shape hook (`agent-plugins/claude/hooks/shape/`), in this repo and in every consumer session the plugin loads in. The layer CHOICE stays judgment; the hook guards only the mechanical shape.

Layer names inside a suite are platform-native on purpose: desktop's `main`/`renderer` and extension's `background`/`view` name the runtimes those platforms actually have. That is vocabulary, not drift — the mirroring rule is about layout, naming, and runner semantics, not about pretending every platform has the same layers.

### Allowed stand-ins

**A test replaces the real thing only when the real thing would reach a cloud, need another operating system, touch another user's processes or take minutes.** A fault it cannot give on demand stays a stand-in too, of that one fault alone. A stand-in of no kind below is a defect, in every package and every brand.

| Kind | Why the real thing cannot run | One example |
|---|---|---|
| **A cloud, or somebody else's server** | A payment provider, an email sender, an AI model, a pixel's script, Google's sign-in, a live brand's site, the project behind the backend's `--production` stack: it costs money, needs a secret or changes real data | [request-per-env.test.js](../../packages/backend/test/payments/request-per-env.test.js) |
| **A program signed in as the developer** | `gh`, `gcloud` and `claude` act on real accounts, with the login the machine holds | [github-repo.test.js](../../packages/devkit/test/commands/deploy/github-repo.test.js) |
| **Another operating system or machine** | One machine runs one system. `process.platform`, Apple's and Windows' signing tools, the Windows runner forced on elsewhere (`OMEGA_RUNNER_FORCE=1`) and a 120 Hz display are given by hand | [validate-certs.test.js](../../packages/desktop/test/build/signing/validate-certs.test.js) |
| **Another browser or runtime** | The suite's Chrome and Node cannot be the other one: Firefox's `browser`, a browser with no `IntersectionObserver`, a scope that holds only `self` | [extension-fallback.test.js](../../packages/extension/test/build/runtime/extension-fallback.test.js) |
| **The machine's other processes, and its desktop** | A reaper would end programs that are not the suite's, and a notification, a keychain query or an opened browser lands on the screen of whoever runs it | [orphans.test.js](../../packages/backend/test/commands/emulator/orphans.test.js) |
| **A person** | Nobody sits at the prompt, the `confirm` dialog or the notification permission. A prompt's keystrokes go in through `setPromptStreams` | [prompt.test.js](../../packages/devkit/test/prompts/prompt.test.js) |
| **Minutes of work** | A brand's whole install, a gulp build, the dev boot and the manage walk have lanes of their own, so a case that proves only the way to one stops at its door | [state.test.js](../../packages/manager/test/brand/state.test.js) |
| **A date or a limit** | A job acts on the 1st of the month, a seeded account is waited for up to 60 seconds, and no busy machine stops at the last millisecond before a limit. The case moves the clock, and the work under it is real | [exec-with-limit.test.js](../../packages/desktop/test/build/signing/exec-with-limit.test.js) |
| **A fault nothing gives on demand** | No emulator fails one write of a batch, throws from a lookup or sends every Auth code. That one call fails, and every other one is real | [atomic-writes.test.js](../../packages/backend/test/events/payments/webhooks/atomic-writes.test.js) |
| **The instant two writers meet** | No input lands another writer between two steps of the code, so the case holds a read or a write until it has | [transition-claim.test.js](../../packages/backend/test/events/payments/webhooks/transition-claim.test.js) |
| **A call that would end the run** | `process.exit`, `app.quit`, an update's install | [manager.test.js](../../packages/desktop/test/main/windows/manager.test.js) |

- **Replace the narrowest part**: one call, one answer, one module, never a whole `omega`, `ctx`, page or Firestore. It goes back when the case ends, and a comment at the site says why the real thing cannot run there.
- **Take the real local thing first**: the Firebase emulators, a Chrome page with its [routes](#a-page-case), a real child process, a server or an npm registry on a loopback port, a brand written to a temp folder. None of these is a stand-in.
  - Apple's push service is such a server: `apnsServer(answer)` of `@omega.js/devkit/test/apns-server` ([devkit](../devkit/index.md#test-modules-srctest)).
- **A normal run never calls a real external service**: the case gives its answer, or skips. `--extended` calls the real one.
- **A production option that only a test passes goes**, and the test reaches the behavior through a public door. One stays only where it replaces one call of a kind above: a program runner, a `fetch`, an API client, the platform.
- **These look like stand-ins and are none**:
  - a recorder that passes the call on, and captured console output;
  - a function's own input, such as the `lookup` a template variable is resolved through, or the strategy a desktop auth case registers through the public door;
  - what the product does by itself under `testing`: the capture of emails, pushes and posts, and the `test` AI and payment providers. Each keeps a run off a cloud;
  - the backend's `routes/test/*`, which the dev palette and the sign-in lanes use;
  - desktop's update simulator (`OMEGA_DEV_UPDATE`) and the switch that shows a run's windows (`OMEGA_TEST_SHOW`), both a developer's own, its `OMEGA_TEST_BOOT*` harness, the way a case reaches the real app, and `OMEGA_TEST_KEEP_USERDATA`, which keeps a second launch from wiping the lock the first one holds;
  - a setting the user has too, such as the MCP router's `MCP_ROUTER_SPAWN_TIMEOUT_MS` and `MCP_ROUTER_IDLE_MS`.

## What needs no test in a brand

- **Content gets no test, written or run.** Content is what a brand adds without changing how its site works: posts, team members, updates, comparison pages, pictures, video, sound, fonts and saved translations.
- **One list says which files those are**: every path the `.gitattributes` at the brand root marks `linguist-documentation`. omega writes the file and keeps it current ([brand.md](../manager/brand.md#brand-root-anatomy)). A website used alone has it at its own root.
  - For content of your own, add a line under Custom, such as `**/_recipes/** linguist-documentation`. `-linguist-documentation` there makes a file code again.
  - Scripts, styles, layouts, sections, themes, `config/omega.json5`, `package.json`, workflows and `.json` data are not on it: a wrong line in one breaks a page.
- **A commit of marked files alone needs no test run.** The commit check of workkit reads the mark from 0.126.0 on. With an older one a post with pictures still needs the run. A commit that changes the `.gitattributes` itself always does.
- **What omega makes gets no test in a brand either**, since omega tests it. Turning the blog on is putting posts in `src/_posts/`: omega builds the blog, category and tag pages from them.
  - In this monorepo the owner is asked before any new test of the blog.
- **A brand tests what omega cannot know**, such as a toy of its own theme.
- With no test run at the commit, this is what still catches a broken post:

| What is wrong | What catches it |
|---|---|
| Two posts at one address | `omega build`, `omega test` and `omega deploy` stop before anything is built or sent, and name both files ([the rule](../web/index.md#one-address-one-file)) |
| Broken frontmatter, an unknown tag or layout | The build stops. Every deploy builds before it publishes, so the live site stays as it was |
| A link or a picture that is not there | `npx omega test`, and a website's deploy right before it publishes. Each names it and its page: the test fails, the deploy warns and still publishes ([the link check](../web/test-framework.md#the-internal-link-check)) |
| A missing description or `alt`, a link to a `#part` that is not there | `npx omega test` alone. The page still works |

## The three verification tiers (what runs when)

| Tier | What | Command | When |
|------|------|---------|------|
| 1: Package suites | Each package's own suite (config, devkit, manager, web, client, backend against the sandbox brand's emulator, …) plus the root `scripts/*.test.js` guards (secrets-copier etc.) | `npm test` in the package; `npm test -- scripts` at the root for the root's own guards | Every checkpoint |
| 1a: Publish rehearsal | The one pack smoke: every publishable packed, scratch-installed, resolved and scanned for raw private refs, then the family's one version (`scripts/release-check.js`) | root `npm test` (`scripts/release-check.serial.test.js`), on each package as it is built; `npm run release:check` alone, which builds them all first | Every checkpoint |
| 2: Corpus (automated consumers) | The **brand-shape corpus** (7+ generated brand shapes: real onboard + real Eleventy builds with per-shape invariants (themes, target combos, content, font preloads); offline, no installs, [scripts/corpus-shapes.test.js](../../scripts/corpus-shapes.test.js)) then the sandbox brand's own suites (its workspace `npm test`, a bare `omega test`: its backend target's suites a REAL consumer + real emulator, beside its web smoke and its e2e; the framework's routes/events/rules suites run against that same target in tier 1, in backend's own `npm test`) | root `npm test`; `npm test -- scripts/corpus-shapes.test.js` alone | Every checkpoint that touches runtime behavior |
| 2a: Sandbox e2e | The **cross-stack e2e** (headless Chromium → website → backend: signup/signin/subscribe/cancel/refund/data-request/delete lifecycle, plus the four chart types drawn as real SVG marks): `brands/sandbox-brand/test/e2e/cross-stack.serial.test.js` on the devkit harness, driving a REAL `@omega.js/web` page served by the REAL `omega dev` against the emulator with its seeded personas, every port allocator-bumped ([#775](https://github.com/omegajs-dev/omega/issues/775)). It is the consumer-brand suite below, run by the brand-root walk; root `npm test` starts the sandbox brand's `npm test`, a bare `omega test` that runs it first, then the backend suites and the web smoke | root `npm test`; `npx omega test` at `brands/sandbox-brand` | Every checkpoint; a CI run or `OMEGA_SKIP_E2E=1` skips it |
| 2b: Verts company-mode e2e | The **cross-brand verts (house-ads) proof** (OMEGA Playground's backend emulator serves seeded `verts` inventory: HTML unit, scoring, 204, fail-closed redirect, whitelist scoping; and The Daily Build consumes as `source: 'company'`: real `@omega.js/config` compose → real `@omega.js/client` resolution → the consumer-built URL fetched against the parent stack) | root `npm test`; `npm test -- test/e2e/verts-company.serial.test.js` alone | Every checkpoint touching the verts chain; a CI run or `OMEGA_SKIP_E2E=1` skips it |
| 2c: Extension auth e2e | The **extension ↔ backend auth boundary in a REAL Chrome** ([test/e2e/extension-auth.serial.test.js](../../test/e2e/extension-auth.serial.test.js)): the playground's extension app builds as a TESTING build, headless Chrome loads it unpacked. A page of the local website with a token nobody asked for signs nobody in. Then the popup presses "Sign in", a persona presses "Allow" on the playground's real `omega dev`, and that answer signs the background SW in. The popup's `omega:syncAuth` gets a fresh custom token for the same uid; then Chrome stops the signed-in worker and a `notes:count` from a document with no page context wakes it, and the restored session answers the signed-in count. Offline by construction (host-resolver rules NXDOMAIN everything but the local stack). It FOLLOWS a bumped port like every other lane ([#744](https://github.com/omegajs-dev/omega/issues/744)): the emulator boots FIRST and the extension builds second, so the bundle task bakes the live ports into `OMEGA_BUILD_JSON`'s `config.dev.ports`, and the lane reads the bake back out of the packaged service worker's own bundle and asserts the baked hosting/auth pair equals the resolved map before Chrome ever starts | root `npm test`; `npm test -- test/e2e/extension-auth.serial.test.js` alone | Every checkpoint touching extension auth, the SW build config, or the `/user/token` wire; a CI run or `OMEGA_SKIP_E2E=1` skips it, and no puppeteer or no [Chrome](../devkit/index.md#which-chrome) → SKIPPED (exit 0, reason printed) |
| 2d: Desktop auth e2e | The **desktop ↔ backend auth boundary in a REAL Electron app** ([test/e2e/desktop-auth.serial.test.js](../../test/e2e/desktop-auth.serial.test.js)): @omega.js/desktop's bundled fixture, as a brand of its own, is built for development and booted by the real boot runner. A SECOND Electron instance brings a link with a real token nobody asked for, and nobody is signed in. Then the window presses "Sign in", a persona presses "Allow" on the playground's real `omega dev`, and a second instance brings that answer: the OS single-instance lock forwards its argv to the running app, whose real `second-instance` → deep-link → auth chain signs it in. All sides are asserted: main on the emulator user with their account read over the backend, and the window and the [DEV panel](../desktop/dev-palette.md) on the same account and its plan (they learned only through the real `desktop:auth:sign-in-with-token` broadcast). Then "Switch account" in the panel, and another account picked in the website's own DEV tab: all of them change to that one. A final sign-out in main ends them: main's session and `auth.user` drop, and the window and the panel sign out on the real `desktop:auth:sign-out` broadcast. Offline by construction: a testing run connects main's auth to the emulator, and the app is built on the same ports | root `npm test`; `npm test -- test/e2e/desktop-auth.serial.test.js` alone | Every checkpoint touching desktop auth, the DEV panel, the deep-link routes, or the `/user/token` wire; a CI run or `OMEGA_SKIP_E2E=1` skips it, and no electron binary (or no built @omega.js/desktop `dist/`) → SKIPPED (exit 0, reason printed) |
| 2e: User flows e2e (real browser) | The **CRUCIAL user flows through the actual UI** ([test/e2e/flows.serial.test.js](../../test/e2e/flows.serial.test.js)): headless Chromium against the playground's full emulator suite (seeded personas) plus the REAL `omega dev`, since the auth-emulator proxy the provider redirect leg needs lives only there. Five areas: four per spec item of [#155](https://github.com/omegajs-dev/omega/issues/155), plus the billing journeys of [#209](https://github.com/omegajs-dev/omega/issues/209): **auth** (the Google picker's real redirect leg on /signup and again with `returnUrl`, `?authSignout=true` + the account page's kick-out, the empty-return loud failure, and the password FORMS: /signin, /signup, /reset), **checkout** (bound state, armed payment buttons, a `_dev_cardProvider=test` payment landing on /payment/confirmation with its order), **verts** (an unfilled slot laddering no-fill → promo, the card content-sized under its slot ceiling, the UTM set on the promo link and the click forwarded out of the frame), **account** (a signed-in policy page rendering the persona's account state from the emulator), **billing journeys** (one paid lifecycle per DEDICATED seeded persona (upgrade, cancel, a declined renewal, a trial converting), each verdict read off the RENDERED account page; the two end states no UI can reach post a hand-built test webhook at the backend exactly as a provider would; the cancel journey also asks for the deletion of the account with a data request open, and takes it back, so the persona stays; the delete section shows its notice before the cancel and its form after). **Hard precondition**: `OMEGA_WEBHOOK_KEY` must be in the playground backend's `.env` cascade: the webhook route authenticates on it, and the lane throws `OMEGA_WEBHOOK_KEY is missing from the playground backend's .env cascade` in its setup rather than running a crippled pass. Unlike every other lane it keeps going past a failed case, and a failed case writes its page's screenshot to `.temp/flows-e2e/screenshots/`; the three boot cases (the website's port, emulator, website) are the exception: when one fails, every later case skips with its reason instead of waiting on a stack that never came up. Owns its stack: both children run on test ports, so it never disturbs a live dev boot | root `npm test`; `npm test -- test/e2e/flows.serial.test.js` alone | Every checkpoint touching auth pages, checkout, the vert ladder, the account page, or the billing lifecycle; a CI run or `OMEGA_SKIP_E2E=1` skips it, and no puppeteer or no [Chrome](../devkit/index.md#which-chrome) → SKIPPED (exit 0, reason printed) |
| 2.5: Wizard journey (outside-monorepo consumer) | The FULL consumer story in a temp brand born OUTSIDE the monorepo from a real `git clone` of the [brand template](https://github.com/omegajs-dev/brand-template) (its `package.json`, the Node version included, and its README's Node line must match the manager's template fixture, else the stage fails naming what to change) → real onboard wizard (flags) replaces the template's two files → `i local` tree link → `omega dev` boot (ready on the emulator's `✓ Personas seeded` line, failed on a seed warning) + branded-homepage probe → headless creds-scrubbed manage (update must build every target) | root `npm test`; `npm test -- test/e2e/journey.serial.test.js` alone: [test/e2e/journey.serial.test.js](../../test/e2e/journey.serial.test.js), one case per stage | The full sequence, and any change to onboard/linking/boot plumbing |
| 3 — Playground (live rehearsal) | The 24-service manage pipeline against REAL cloud (Firebase, Cloudflare, SendGrid, …) | `npm run pipeline` in `brands/playground-omega` | SPARINGLY — Ian-authorized (real infra, real cost) |
| C: Consumer brand e2e | Every OMEGA brand's OWN browser suites, the kit suite files under `<brandRoot>/test/e2e/` on the manager's door, [@omega.js/manager/test](../../packages/manager/src/test/index.mjs), which passes on devkit's door and the [end-to-end harness](../../packages/devkit/src/test/e2e-harness.js): the brand's real pages against its real local stack (the backend emulator with its seeded personas plus the real `omega dev`), on allocator ports beside a live dev boot. The brand-root walk, the `--target` picker and the fanned-out flags: [../manager/brand.md](../manager/brand.md) ([#775](https://github.com/omegajs-dev/omega/issues/775)) | `npx omega test` at the brand root, on the kit's runner one file at a time before every target (a `test/e2e` row in the summary) | Every brand checkpoint. Tier 2a IS this lane, run by the sandbox brand; OMEGA Playground carries one too (`brands/playground-omega/test/e2e/auth-return.serial.test.js`: a signed-out visit to a gated page lands on sign-in) |

**Opt-in lanes are not a tier and never join a run by accident.** A lane is a set of suites that exist only for the real external thing — credentials, the network, a vendor CLI — plus a GATE deciding whether they may run at all. It is reached exactly one way, `npx omega test --lane=<name>`, and a gate that cannot be satisfied prints ONE skip line and exits clean; the lane's own `test/<lane>/` directory is excluded from discovery unless its gate opened it, so no default run, no CI tier and no path filter can pull it in. Today there is one: backend's `--lane=stripe-live`, which forwards REAL Stripe test-mode webhooks into the local emulator and refuses to open on anything that is not an `sk_test_` secret ([docs/backend/test-framework.md](../backend/test-framework.md#opt-in-lanes---lane)). Distinct from `--extended`, which is a *mode* letting the same suites make real calls.

**Root `npm test` is `workkit test --pool=1`, the kit's runner from the root** (the kit's README, § The run). It runs the root's own suites first: every `*.test.js` under `scripts/` and `test/e2e/`, then the `*.serial.test.js` files, which are the publish rehearsal (tier 1a) and the end-to-end files (tiers 2b to 2e and 2.5, skipped on a CI run). Then it starts each workspace package's own `npm test`, each one's output printed whole under `▶ <name>: npm test`, and ends on one row per package and one totals line; any failure exits 1.

- The workspaces are `packages/*` and `brands/*`, and a package with no `test` script is not started: of the brands only `brands/sandbox-brand` has one (a bare `omega test`: its `test/e2e` first, then its backend and web targets), so the playground, the newsflash brand and the naked brand never run in a root run, and nothing in it boots a live cloud stack.
- Tier 1a runs two ways ([which builds what](#the-publish-rehearsal)): in root `npm test`, through `scripts/release-check.serial.test.js`, and by hand as `npm run release:check`. The plugin matrix below skips there unless asked.
- The playground targets' own suites run by hand from the brand root (`cd brands/playground-omega && npx omega test --target=<framework> ...`). The sandbox is offline-only (fake `demo-*` project); the journey brand is `demo-*`/`.invalid`-scoped and creds-scrubbed; the playground is the only tier that touches real cloud.

**The packages run one at a time, in folder order**: the root script's `--pool=1` sets the width of the root's own suites and of its package pool, because backend and the sandbox brand share one emulator, config and web share fixed ports, and the kit has no mark to run one package alone. Each package's own width is its own run's (backend, desktop and extension run their files one at a time).

- **A full run leaves every file and folder of the code as it found it**, by content and by time ([#1696](https://github.com/omegajs-dev/omega/issues/1696)). So after a red run the next `npm test` goes on with what is not green yet. An edit, a build or an install in between starts it from the top (the kit's `docs/project-state.md` § The proof).
- **What has to be built is built before the run, never in it.** The root's `pretest` script builds each package that is behind its source and leaves the others alone ([`fresh-dist.js`](local-dev.md#building-what-is-behind-with-no-verb)).
  - npm starts it before ANY root run, one of a single guard suite too.
  - `OMEGA_SKIP_FRESHNESS=1 npm test -- scripts/<file>` leaves the builds alone. Use it in a checkout where another terminal tests at the same time, and while a package does not build.
- **A suite changes no file that git tracks.** A file it has to change is a copy of its own, in a folder from `mkTmp()`. One that packs a package calls `packPackage()` of `scripts/release-check.js`, which packs it as it is built.

**The Claude plugin matrix stands outside the root battery.** `OMEGA_PLUGIN_E2E=1 npm test -- test/e2e/plugin.serial.test.js` ([test/e2e/plugin.serial.test.js](../../test/e2e/plugin.serial.test.js)) proves which copy of the omega plugin each session loads ([agent-docs.md](agent-docs.md#the-omega-plugin-reaches-every-machine-from-the-right-place)). It runs REAL Claude Code, one headless session per row, in a throwaway config folder (`CLAUDE_CONFIG_DIR`), so the developer's own machine state is never read or changed. Both machines meet the real install helper, and every brand carries what the real settings writer leaves. The matrix runs in a fixed order, and each row checks the copy loaded at session start:

- **Consumer machine** (no `omega` marketplace until the install helper adds it from GitHub, standing in offline; it never runs `omega i local`, so it has no linked brand and no monorepo), five rows, each loading the GitHub copy: an empty folder, live brand 1, live brand 1 again, live brand 2, the empty folder again.
- **Developer machine** (its own `omega` marketplace pointed at the fixture checkout by hand first, which the helper leaves alone), seven rows, each loading the checkout's copy: an empty folder, live brand 1, a linked brand, live brand 1 again, the monorepo, live brand 2, the empty folder again. No brand moves the machine's `omega` record.

A run takes minutes, so the file skips itself unless `OMEGA_PLUGIN_E2E=1` asks for it, and root `npm test` never sets that; run it after any change to the plugin's name, the manifest, the settings writer or the machine helper. No `claude` on the machine → SKIPPED (exit 0, reason printed).

**One seeded persona, one testable purpose** (Ian 2026-08-19, [#369](https://github.com/omegajs-dev/omega/issues/369)). Every persona the backend seeds ([packages/backend/src/test/test-accounts.js](../../packages/backend/src/test/test-accounts.js)) is a FULL realistic account — a real profile, a real signup context, the devices an established user is signed in on ([#327](https://github.com/omegajs-dev/omega/issues/327)) — carrying exactly ONE distinguishing state on top, and a lane reads that state off the persona built to demonstrate it. New state gets a NEW persona, never a rider on an existing one: referrals live on the `referrer`/`referred` pair alone and were stripped back off the steady-state subscriber QA signs in as to check billing ([#363](https://github.com/omegajs-dev/omega/issues/363)). A persona telling two stories makes a failure ambiguous about which one broke, and it quietly answers the assertion the other lane came to make.

**And every account a test uses is DECLARED there, never minted mid-test** (Ian 2026-08-20, [#406](https://github.com/omegajs-dev/omega/issues/406)). The isolation doctrine covers all suites, not just payments: an account is exclusive to the one suite that drives it, so suites run in any order with no state pollution, and the healthy ones live in the roster as machinery personas (no `palette` label — machinery is never offered to a human in the dev switcher) named for the suite that drives them. A suite still writes the STATE its scenario starts from; what it no longer does is stand the account up. The one exception is a deliberately BROKEN state — an auth user with no doc, a doc with no auth user — which the seed cannot make by construction, so the guard suites that need half a pair build it themselves, in the suite, with `admin.auth().createUser` ([packages/backend/test/routes/payments/checkout/purchaser-guard.test.js](../../packages/backend/test/routes/payments/checkout/purchaser-guard.test.js)).

**Every suite file's result pipe carries a stdout guard** ([#356](https://github.com/omegajs-dev/omega/issues/356)). The kit's runner reads a suite file's results as v8 frames on that file's STDOUT, and console bytes on the same fd desync node 24's parser: a multibyte character behind a frame makes its SIGNED length negative and the whole FILE dies with `Unable to deserialize cloned data` ([#321](https://github.com/omegajs-dev/omega/issues/321)).

- The kit's own door and runner carry the kit's guard, which hands a spawned child stderr in place of an inherited stdout; `@omega.js/devkit/test` loads no guard of its own.
- So a package's `test` script never spells `node --test` itself: the nine libraries and web run `workkit test`, and backend, desktop and extension each run their own CLI file, whose `omega test` starts the kit's runner.

**Every suite file runs on a throwaway omega home and Claude config folder of its own, taken by the test door it loads** ([#1305](https://github.com/omegajs-dev/omega/issues/1305)). A `loadConfig()` can write its brand's line in the machine's brand list (`~/.omega/brands.json`), and a verb that checks the omega plugin reads Claude Code's settings. So `@omega.js/devkit/test` loads its `temp-home.js` before anything else: it points `OMEGA_HOME` at a fresh temp folder, and `CLAUDE_CONFIG_DIR` inside it, for the suite's process and every program it starts, and removes the folder when the process ends. Every package's door passes devkit's on, and the kit's runner runs each suite file in its own process, so each file has a home of its own and no suite asks for one.

- What the home starts with:
  - under a plain `workkit test` (the libraries, web and the repo root), nothing;
  - under an `omega test` verb, known by the run facts file it names (`OMEGA_TEST_RUN`), a copy of the brand list that verb runs on, so a brand's suite still finds its company and writes only to its copy.
- A framework's own run takes an empty home in the verb too, before its first config load, so the verb, its suites and what it boots stay off the real one: backend's for its bundled fixture and the sandbox brand, desktop's and extension's for their bundled fixture ([backend](../backend/test-framework.md), [desktop](../desktop/test-framework.md#running-tests)).
  - Each verb takes it through `fixtureScratchHome(project, own, { env })` from `@omega.js/devkit/test/scratch-home`, `own` the package's own projects; a project `OMEGA_TEST_BOOT_PROJECT` names beside those keeps the real home in the verb.
  - firebase-tools' function scan builds its own environment, and the backend records nothing there.
- A brand's verb process keeps the real home: it loads that brand's own config, so the line it writes is true, and its build may translate through the developer's Claude login. So no module a verb loads may load a test door, which would move the verb's home too.
- A case that needs a brand list of its own names a home on its `env`: `ownEnv({ OMEGA_HOME: mkTmp('my-home-') })`. It lies in the temp folder, or no brand a case stages there gets a line in it ([how](../manager/company.md#a-copy-in-the-temp-folder)).
  - A suite that stages a brand or a company under the id of a real one always does. The list keeps a line's folder while that folder holds the brand, so on a copy of the real list the staged one would never be read.
- A throwaway folder does not stop a program from running: a manager suite that drives code able to run `claude` or `gh` loads `test/lib/machine-floor.js`, which puts a failing one of each first on the path.
- A root check fails a suite file that takes its words from `node:test` or `workkit-core/test` and loads no omega test door, naming it.

- **A case that reads a verb log hands the verb `ownEnv(CI_FLAGS)`**, the list from `@omega.js/devkit/ci` ([#1101](https://github.com/omegajs-dev/omega/issues/1101)).
  - The tee declines under `CI`/`GITHUB_ACTIONS` ([logging.md](logging.md)). The copy holds neither name, so the case proves the tee on a runner instead of skipping there.
  - A case that sets `CI` on purpose keeps it.

- **Each case owns what it changes.** A case that changes a thing gets its own copy of it, so nothing needs restoring when it ends:
  - its own temp folder (the door's `mkTmp` and `writeTree`) and its own staged target or brand;
  - its own page: `casePage` opens one per case, in a browser context with its own storage and cookies, closed when the case ends ([a page case](#a-page-case));
  - its own accounts and documents: ids no other case uses, and a shared collection is read by those ids, never counted whole. A case that must hold a whole collection takes a Firebase project of its own on the emulator;
  - its own env object, handed to the code as `env`, never a `process.env` edit ([a test's environment](#a-tests-environment));
  - its own exit code: a CLI command returns its code, devkit's router answers it from `Main.process()`, and only the bin entry (`exitWith` in `@omega.js/devkit/omega-bin`) sets `process.exitCode`, so a case asserts the returned code and touches `process.exitCode` nowhere.
- **Saving and restoring shared state is the fallback**, only where no own copy can exist, with one comment at the site saying why.

**A fixture certificate with an explicit validity window (an expired one, or one ending on a chosen day) is minted by `mintCert({ keyPath, certPath, days, subject, outform })` from `@omega.js/devkit/test/mint-cert`** ([#1102](https://github.com/omegajs-dev/omega/issues/1102)), never by `req -x509 -not_before`/`-not_after` (OpenSSL 3.4 and later only). It signs through `openssl ca -selfsign` with a throwaway config and database, which every openssl a test meets accepts (the runner's 3.0, a Mac's LibreSSL); a negative `days` is already expired, a missing key file is generated first, and the file is DER unless `outform: 'PEM'`.

- **A call that awaits a promise made in a page or a worker holds that promise there until its value has arrived**, through `@omega.js/devkit/test/page-call`, never a bare `page.evaluate` or `Runtime.evaluate`. Why, and how the hold works: [devkit/index.md](../devkit/index.md#test-modules-srctest).
  - A puppeteer page: `callPage(page, fn, ...args)`, which a lane imports from `@omega.js/devkit/test/e2e-harness`.
  - A raw `Runtime.evaluate`: `evaluateHeld(send, params)`, with the params the plain call takes.
  - An extension boot case in Node: `callPage(tab, fn, ...args)` from `@omega.js/extension/test`, on a page `extension()` opened ([extension/test-framework.md](../extension/test-framework.md#boot-cases-in-node-extension)).

**A test run has ports of its own, 20,000 above the usual ones** ([#1663](https://github.com/omegajs-dev/omega/issues/1663)). A developer's live stack keeps its ports, one that starts meanwhile finds the usual ones free, and two test runs at once each get their own ([how](config.md#port-auto-allocation-n7)).

- `omega test`, the end-to-end harness, the root's end-to-end files, the journey run and every verb a suite starts through the door (`verbEnv`) run with `OMEGA_TEST_PORTS=true`. The emulator prints what it took: `Test ports: auth 29099, functions 25001, hosting 25002 (npm start keeps the usual ones)`, with every port in it.
- A port `config/omega.json5` pins stays where it is pinned, in a test too.
- A test run keeps its port map in `.temp/ports-test.json`, never in the `.temp/ports.json` of `npm start`. A process that builds against a test stack, or reads its map, needs `OMEGA_TEST_PORTS=true` in its own environment too.
- **Two test runs of one backend can run at once.** Each has a database and files of its own ([what they share](../backend/test-framework.md#two-runs-at-once)).
- A case that needs numbers of its own, for pins say, takes them from the door's `freePorts(names)`, which keeps none of them.
- Every lane FOLLOWS the resolved map, the extension lane included: it builds after the boot, so the map is baked into the artifact the SW reads ([#744](https://github.com/omegajs-dev/omega/issues/744)). A suite of a brand's own reads a port from its run (`config.emulatorPorts`), never types one.
- Where the backend needs the website's address, the LANE picks that port and hands it to both children as `OMEGA_WEBSITE_PORT`: the backend builds checkout confirmation URLs from it and boots first. The port stays the lane's until the lane ends.
- The small emulators a suite boots for itself (`@omega.js/devkit/test/firebase-emulator`) take their five ports the same way, so two suites never share one.

**The auth lanes divide by SURFACE.** `npm test -- test/e2e/auth-token.serial.test.js` ([test/e2e/auth-token.serial.test.js](../../test/e2e/auth-token.serial.test.js)) is the WIRE-CONTRACT suite of the two ways an app comes by a token: the desktop auth lib required in-process from node against the emulator, and a person in a real Chrome who signs in at the app's own address and presses "Allow" on `/token`. Tiers 2c and 2d are the REAL-SURFACE proofs of the same chain: the extension's background SW inside actual Chrome, and the desktop app inside actual Electron with a real OS-delivered deep link. A change to the token wire runs that lane; a change to how either app RECEIVES it runs its real-surface lane.

**One sign-in mechanism on web, desktop and extension, and no test credentials** ([#904](https://github.com/omegajs-dev/omega/issues/904)). Every lane that signs in boots the playground emulator WITH its personas seeded, asks the backend for its OWN machinery persona through `GET /omega/test/roster?machinery=true`, and signs in with the fixed test password ([scripts/roster-persona.js](../../scripts/roster-persona.js), the one helper they share: a lane names only its persona's localpart and makes one call, and the helper resolves the playground backend's config itself and owns the persona email, the localpart on the brand's host, the seeder's own derivation). From there each lane proves its own seam: desktop (2d, `_test.desktop-auth-e2e`) the deep link, main's bridge, the renderer's window state and a sign-out both sides follow; extension (2c, `_test.extension-auth-e2e`) the background custom-token relay, then a popup opened afterwards syncing its own page and rendering signed in; web (2e, `_test.flows-signin`) the /signin and /reset forms; the wire suite (`test/e2e/auth-token.serial.test.js`, `_test.auth-token-e2e`) the desktop lib's token exchange from node. The `machinery` switch is honoured only on a backend running as `testing` (every emulator run is), and the dev palette never passes it, so humans still see the labeled personas alone. No suite creates an account, mints a token from a service account, or reads a credential from `.env`: the old `OMEGA_TEST_FIREBASE_ADMIN_KEY` / `OMEGA_TEST_USER_UID` pair is retired, and there is no real-account lane.

**Every end-to-end suite leaves its environment logs.** Each keeps its emulator, dev server, page and worker consoles and screenshots in its own dir under `.temp/` ([logging.md](logging.md)), truncated per run; read them instead of re-running a suite to see what it said.

- **A suite about a watch saves each edit once.** [omega's one watcher](../devkit/index.md#the-one-file-watcher) sees every save, on a busy machine too, and it listens from the moment it is called. So no suite saves again, and none waits for a watch to be ready.
  - Web's suites that wait for a rebuild live in `packages/web/test/commands/dev/watch/`. `watchEleventy` of `test/lib/timeouts.js` starts one case's watch as `omega dev` does, and its `edit()` judges an edit by the build that held it: the page carries it, and no build held a file the edit did not write.
  - `startDevRun` of `test/lib/dev-run.js` is a real `omega dev` in a process of its own, and `openPage` hears what an open page is told.
  - The order of saves and builds has its own suite, `test/commands/dev/watch-batches.test.js`: it hands the changes to the watcher itself, so the platform plays no part.
- **A case about a system that says nothing, or says it late or twice, takes `silentWatch(t)`** from the test door ([devkit](../devkit/index.md#test-modules-srctest)). `startDevRun` does the same for a whole run with `{ silent: true }`.
  - The watcher's own suites are in `packages/devkit/test/watch/`.
- **The timeout of a wait for a rebuild reads the machine**: `rebuildTimeoutMs()` is 30 seconds times the 1-minute load average per processor core, from 1 to 6 times. An idle machine keeps 30 seconds, and a hang still ends.
  - A wait that ran out (`waitForRebuild`) names the time that passed, how its timeout was worked out and the last build it saw, so a slow build reads differently from a watch that never woke.
- **Those suites run one at a time, after every other file has ended**: each is named `*.serial.test.js` ([web/test-framework.md](../web/test-framework.md#how-the-files-run)), because each case waits for several builds in a row. The folder is the list, and `watch-timeouts.test.js` checks each name in it.

**Skip knobs** (all documented in their files' headers too): `OMEGA_SKIP_E2E=1` (every end-to-end file, root and brand, which also skips on a CI run: both halves from `e2eSkipReason` in `@omega.js/devkit/test/e2e-harness`), `OMEGA_PLUGIN_E2E=1` (runs the plugin matrix, which skips without it), `OMEGA_SKIP_JOURNEY=1` (journey), `OMEGA_JOURNEY_STRICT=1` (an unreachable journey network fails instead of skipping), `OMEGA_JOURNEY_KEEP=1` (keep the temp brand after a green run).

**The emulator ready timeout scales the same way** ([#332](https://github.com/omegajs-dev/omega/issues/332)): a boot's port sweep could stall on a network mount (lsof against a Time Machine volume), so every self-booting backend lane waits `OMEGA_EMULATOR_READY_TIMEOUT` ms (default 180000) for "All emulators ready" before declaring the boot dead. A junk value throws.

**The boot's port handling stopped paying for that stall, and says up front when it cannot work** ([#332](https://github.com/omegajs-dev/omega/issues/332)). The sweep after a stop bind-probes a port before asking lsof who holds it: a free port has no holder to name, so a normal boot shells out zero times instead of once per port. It looks at the ports of its own run and at no other. `omega test`'s "is an emulator already up" check is a connection, which takes no port even for a moment, so it never gets in the way of a stack that is starting there. And every boot runs a PREFLIGHT before spawning firebase: after the allocator has bumped around whatever it can, any port the child still has to bind and somebody else holds fails the run immediately with a report naming each port and the dev stack to stop, rather than a stack that never comes up and a burned ready timeout. Every self-booting lane inherits it, because they all boot through the same `omega emulator` path, and the new start without a port that a program that is no omega run took mid-boot, hosting's, Pub/Sub's and the HTTPS server's included, up to three boots in all, is proved on that path, against the real firebase-tools child on a throwaway project off the classic ports, and against a stand-in where only a stand-in can time it (`packages/backend/test/commands/emulator/port-retry.test.js`). `omega serve` and a website's `omega dev` have no second start: `test/commands/serve.test.js` and web's `test/commands/dev/lost-port.test.js` prove that each ends naming the port.

### The publish rehearsal

- The one pack smoke, `releaseCheck` of `scripts/release-check.js`. It packs every publishable and installs each tarball in a scratch folder, its published @omega.js runtime deps from local tarballs too. Then it `require.resolve`s the package, scans what was installed for raw private @omega.js references, and checks the family's one version.

| How it starts | What it packs |
|---|---|
| Root `npm test`, through `scripts/release-check.serial.test.js` | Each package as it is built. One that is behind its source is built first |
| `npm run release:check` by hand, the check before a publish | Every package, after a real prepare of them all, vendoring included |

- `--only=web,manager` checks a subset; `--keep` preserves the scratch dir. By hand they follow npm's own `--`: `npm run release:check -- --only=web`.

## A test's environment

- **A test hands the code it tests an env object of its own**, through the one option named `env`, which defaults to `process.env` ([config.md § The `env` option](config.md#the-env-option)).
  - Nothing changes `process.env` and puts it back unless only the process can hold the value.
  - The helpers come from the door, `@omega.js/devkit/test`, each described in [devkit/index.md](../devkit/index.md#test-modules-srctest).
- **The value differs by case: `ownEnv(vars)`**, a copy of `process.env` with `vars` applied. `undefined`, or a list of names, removes a name.
  - `loadConfig(dir, target, { env: ownEnv({ OMEGA_HOME: mkTmp('home-'), CI: undefined }) })`.
  - A list of names cleared and others set over them is `{ ...ownEnv(NAMES), KEY: 'x' }`.
  - Every call of one run gets the same object: a key one step writes there is read by the next.
  - `ownEnv()` starts from the process, which names the suite's throwaway home, so its copy is safe.
  - Never `env: {}` to code that loads a brand or starts a program: an env built from nothing has no `OMEGA_HOME`, so it falls to the real home, and with no `PATH` it finds no program.
- **Every case of the file shares the value: `applyEnv(vars)` once, at the top of the file**, before any case, its answer unused.
  - The runner starts each suite file in its own process, so that process is the file's own copy and nothing puts it back.
  - A value that exists only once a step has run (an emulator's port) is set the same way at that step, once.
  - An `inApp` call starts its own app, so a value set inside one is that app's alone.
- **The fallback changes `process.env` and puts it back**, with one comment at the site saying why. It is allowed only where no `env` reaches the reader:
  - a library nobody here owns reads the process (`firebase-admin`, Google's auth library), or the value belongs to the whole process (`TZ`);
  - the answer is about the process itself, such as desktop's `isTestRun()`, which takes no `env` so no test can switch its guard off;
  - a door takes its value from the process alone, such as `inApp`, which reads the run's facts there;
  - a module reads the env as it loads, or gulp calls it with a callback alone. Desktop and extension each make their `inProject` from `@omega.js/devkit/test/in-project` for that, which swaps the folder, the module cache and the env together.
- **The fallback's forms**: `withEnv(vars, fn)` for one body, `t.after(applyEnv(vars))` for a whole case, and `replaceEnv(env)` from `@omega.js/devkit/test/replace-env` where the process must hold exactly one set, put back with the copy saved before it.
- **No assert compares or prints an env object**: its failure would print the shell's secrets. It compares the keys the case means, or a yes or no.
  - That a run left the process alone is `assert.deepStrictEqual(changedEnvNames(before), [])`, with `before` the copy `{ ...process.env }` taken ahead of it: names alone, never a value.

## A page case

- **A web or client unit case that touches the browser runs its module in a real Chrome page of its own**, through `casePage` from the door (`@omega.js/web/test`, client's `test/lib/door.js`), and checks in Node. No suite builds a `window`, a `document` or an element:

```js
const { load, call, requests } = await casePage({
  url: 'https://brand.test/payment/checkout',
  cookies: { _ttp: 'TTP-COOKIE' },
  routes: { 'POST /omega/payments/intent': { json: { url: 'https://provider.test/checkout/abc' } } },
});
await load({ api: API_ENTRY });
await call(async ({ api, omega }, config) => {
  await omega.initialize(config);
  await api.createPaymentIntent({ state: { product: { id: 'premium' } }, provider: 'stripe', formData: {} });
}, { ...PAGE_CONFIG, environment: 'production' });
assert.deepStrictEqual(requests('POST /omega/payments/intent')[0].body.attribution, { cookies: { ttp: 'TTP-COOKIE' } });
```

- **`casePage`** also takes `html`, `timeZone`, `media` and `permissions`. Its page closes when the case ends, and where no Chrome is installed the case skips. An `http://` address has no `crypto.subtle`.
- **`load({ name: file }, { stubs })`** runs once per page, after any setup the modules read as they load. **`call(fn, ...args)`** hands `fn` those modules and the real `omega`. `fn` sees nothing of Node's, and arguments and answer are plain JSON; a helper many cases share goes in a page module under `test/lib/page/`.
- **A route** is `'[METHOD ]/path'` or a full address, answered with `{ status, json | body, headers }`, `{ abort: true }` (a dead network, or a page sent elsewhere that stays) or a function in Node. Tracking and error services are recorded and answered 204. Any other request fails the case, and so does an error outside a call or an unanswered `confirm`.
  - A popup, another site's frame and a service worker are heard as the page is. A suite answers its own page's questions with `page.on('dialog', ...)`; a popup's is always dismissed and fails the case.
- **A signed-in person** in the client's and web's own suites has signed up, agreed to the terms and just been seen, unless the case says otherwise (`settledDoc` in `@omega.js/devkit/test/settled-doc`). So the page has no `POST /omega/user/activity` to send by itself.
  - They always have a picture. A case whose markup shows it answers `https://ui-avatars.com/api/` on its routes, or gives the person a picture of their own.
- **A wait of minutes** is `clock.pause()`, then the `call` unawaited, then `clock.advance(ms)`. `page` is puppeteer's own, for real clicks and keys.
  - A case about animation frames runs on the real clock, with `t.waitFor` around a `call`. One frame can still run during a `clock.advance`, so no case counts on frames standing still.
  - Wait for `omega.auth.settled` before pausing when the page signs in: a `call` that waits on a page timer never returns while the clock stands.
- **A computer's setting that changes while the page is open** is `await changeMedia(page, { 'prefers-color-scheme': 'dark' })`, from devkit's `test/case-page`. What the page did about it is there to read once it settles.
- **A case about how a really built page looks** opens it with `builtPage` (`packages/web/test/lib/built-page.js`). It builds a small production site, its stylesheet purged, once per theme in a suite's process, and opens one page of it through `casePage` in light or dark mode, for a `brand.color` when one is given.
  - It answers what `casePage` does, with six reads beside it: `colors` (a word's color and the ground under it), `hints` (the same of an empty field's hint), `pixels` (an element's whole picture), `down` and `face` (the colors painted on the screen, `face` of one part of an element's width when it is told `from` and `to`), and `fill` (how far a slider says it is filled).
  - `down` leaves out a color thinner than half a CSS pixel, which is a soft edge, and one a step off the color above it, which is a shadow.
  - The page's own scripts are left out: a case loads the modules it is about.
  - It shows the page as its visitor has it once loaded: the motion mark is set, and the parts that come in on scroll are in place. A case about a part that is still hidden opens the page another way.
  - A suite that has a build of its own makes such a page from it with `asLoaded(html, mode)` and `assetRoutes(outDir)` of the same file.
  - The site holds a page of controls, `/controls`, with every outline button on the page and on a card (`OUTLINES`). It holds the same page twice more: with a sheet of its own that reads the theme (`WITH_SHEET`), and with one that brings Bootstrap's rules a second time (`WITH_RULES`).
- **A case about a page that starts itself** opens it with `runningPage` (`packages/web/test/lib/running-page.js`). It serves the scripts the real asset build made for that theme and address, so the main bundle, the theme, the sections and the page's own module start as in a visitor's browser.

## The brand-shape corpus (cp197)

Tier 2's opening act ([scripts/corpus-shapes.test.js](../../scripts/corpus-shapes.test.js), one case per cell, in root `npm test`): a matrix of brand SHAPES: target combos (web-only, the default derivation, which is the website alone, all-four, backend-only, desktop+extension), themes (classy, newsflash), content (a real `_posts` entry the blog must list). Each is born through the REAL onboard in a temp dir (config validates, git initializes) and, for web cells, built the way `omega build` builds: `ensureTarget`, then `buildSite` with the whole asset lane, from the target root, writing a real `dist/` the invariants then READ (no installs; every dependency resolves from the monorepo). Per-cell invariants: branded homepage, `data-theme-id`, `/blog`, sitemap + robots, font preloads. Rendering against a hand-built asset manifest instead proved the fixture rather than the product, and the font-preload list (a product of the compiled sheet) failed on every web cell until the stub went ([#776](https://github.com/omegajs-dev/omega/issues/776)). Fully offline; failing cells keep their temp brand for autopsy. A new shape = a new `CELLS` row, never a new harness. One cell brings its own FIXTURE: `shape-theme-override` drops a consumer-local tier-2 theme over the default one before that same shared build runs, then reads every file kind the cascade resolves back out of `dist/`: layout, include, the theme scss entry, a section's html, a section's own js, the base js an `inherit: ['js']` folder left to the chain, and the packaged skin's `_theme.js` a shadowing theme inherits by shipping none ([#773](https://github.com/omegajs-dev/omega/issues/773); the fixture is `scripts/corpus-fixtures/theme-override/`). The journey lane (below) covers the one axis this can't: the outside-monorepo install/boot/manage story.

## The wizard journey lane (cp195)

The scripted form of the cp194 hand rehearsal: proof that a consumer OUTSIDE the monorepo (where hoist-luck can't save anything) can live the whole story. Mechanics: `@omega.js/devkit/test/journey-harness` (spec-driven: `{ id, origin, url, targets, expect }`, where `origin` is the clone's own repo URL, never fetched; a corpus of brand shapes can reuse it); suite: [test/e2e/journey.serial.test.js](../../test/e2e/journey.serial.test.js), one step per `JourneyRun` stage method (`clone`, `onboard`, `link`, `bootDev`, `homepage`, `sampleContent`, `shutdown`, `manage`) and `finish()` in its `after`.

- **Preconditions skip, never lie**: no network (the npm registry, the brand template's host) → every case skips naming what is unreachable, and the lane exits 0 (`OMEGA_JOURNEY_STRICT=1` turns that into a failure). `OMEGA_SKIP_JOURNEY=1` skips outright.
  - The machine tools the born brand's backend needs are declared on the suite's `describe`, `needs('firebase', 'java')`, so a missing one fails the file by name, strict or not. A run the journey skips anyway (CI, `OMEGA_SKIP_E2E`, `OMEGA_SKIP_JOURNEY`) never asks.
- **Runtime legs run creds-scrubbed**: `omega dev` and manage children get credential-shaped env vars stripped, a key file's path (`*_SERVICE_ACCOUNT`) included.
  - `gh`, `firebase` and `gcloud` each look for their own sign-in in an empty folder under the run's temp root, so each one's stored login is out of reach. The variable that names it is `signIn.store` of its row in [the env schema](config.md#what-a-row-says-of-a-file-a-sign-in-or-a-permission).
  - `GOOGLE_APPLICATION_CREDENTIALS` is pointed at `<root>/gcloud/application_default_credentials.json`, a file never created: Google's auth library reads that variable first and fails on the missing file, so firebase-tools never falls back to the application default credentials stored under the home folder. A throwaway `HOME` is not used, since it would move the npm cache and the emulator downloads. A signed-out gh makes the repo service skip, like a missing key. The journey must never reach a real cloud. Install legs (onboard/link) skip the scrub.
- **One scrub, every caller**: `scrubCredentialEnv(env, homeRoot)` lives in `@omega.js/devkit/test/credential-scrub`, and the home root is required (without one it throws), so no caller can strip keys and leave a stored login in reach. The journey passes its temp root; the onboard wizard's test seams and the brand-template first-run test each pass a throwaway root of their own.
- **Every leg runs on a throwaway Claude config and omega home**: install and runtime children alike get `CLAUDE_CONFIG_DIR` at `<root>/claude` and `OMEGA_HOME` at `<root>/omega-home`, so the plugin steps and the brand list never reach the developer's own. The lane's own read of the brand's targets records no line. The temp root's removal removes both.
- **The boot stage proves a live backend**: `bootDev` waits for the emulator's `✓ Personas seeded (N accounts)` line beside each target's ready line, and fails at once on a seed warning (`Persona seeding failed`, `completed with errors`, `Skipping persona seeding`), or on the manager's `✖ <target> exited (code N)` line for any leg, naming the matched line and the stage log. A backend whose functions never loaded cannot seed, so it cannot pass the stage; `startServer`'s `failPatterns` carry the warnings, the same `{ key: RegExp }` shape as its `readyPatterns`.
- **That `omega dev` starts no watch of the monorepo** (`OMEGA_SKIP_WATCH=1`): its first pass would build every package again, in the middle of a test run. The watch has suites of its own.
- **The manage scorecard** comes from the brand's `.omega/runs/*.json`: `update` must succeed and no service may error except the allowed set (default `{testing}` — the live-URL probe of a never-deployed `.invalid` brand fails by design).
- **Artifacts**: numbered stage logs in `.temp/journey/`, and each stage's verdict on the runner's own case line (a `✗` names the stage that broke); on failure the temp brand is KEPT and its path printed (`OMEGA_JOURNEY_KEEP=1` keeps it on success too).
- Heavy by design (registry installs, all-four app builds) — that's the point; it caught brand-root manager resolution (#8), the ambient-Node engines stamp (#9), and the stale-manifest clobber + linked-prepare destruction (#10) on its first runs.

# Test scoping (`omega test`): one flag set

- `omega test [--target=<names>] [--scope=brand|framework|all] [--filter=<text>] [--pool=<n>] [paths]` is the same on web, backend, desktop, extension and custom targets, at a brand root, in a target, and in a monorepo brand alike.
- One reader parses it for every verb: `readTestArgs(options, place, lanes, { pool, args })` in `@omega.js/devkit/test/scope` ([devkit/index.md](../devkit/index.md#test-modules-srctest)), `place` being `root`, `target` or `package`, `lanes` the lanes the verb declares (null at a brand root, which hands each `--lane` to the targets declaring it).
- **A bare test run from a brand or a target never drags the framework's suites in**: the framework scope is always an explicit choice.

## The flags

| Flag | What it picks |
|------|---------------|
| `--target=<names>` | A comma list of target names, at a brand root only. Left off there, every target runs. |
| `--scope=brand` | The default with no path: the target's own `test/`, never the framework's. |
| `--scope=framework` | The framework's shipped `test/`, run against the target. |
| `--scope=all` | Both: the target's `test/` first, then the framework's. Either failing makes the exit 1. |
| `[paths]` | Suite files, folders or quoted globs, read from the folder the command runs in (below). |
| `--filter=<text>` | Only the cases whose name holds the text, in every chosen scope. The text follows `=`, as the kit reads it, and a filtered run is never recorded as proof. |
| `--pool=<n>` | How many suite files run at once, handed to the kit. Backend, desktop and extension take only 1: their suites share one emulator or one app. |

- **A path is read from the folder the command runs in**, as git, eslint and Node read one, and from nowhere else: in a target, at a brand root, at the monorepo root and in a package alike.
  - In a target: `npx omega test test/build/config.test.js`, or `npx omega test test/build` for a folder. Below its root the run is still the whole target's: in its `test/`, `npx omega test build/config.test.js` is that same file, and the run prints it as typed. At a brand root the same file is `targets/<name>/test/build/config.test.js`.
  - A framework's own test is named by where it is, through `node_modules`: `npx omega test ../../node_modules/@omega.js/web/test/styles/orphan-properties.test.js` in a target. A path is looked for in the target's suites and the framework's alike, so it needs no `--scope`; a `--scope` beside it limits it to that scope.
  - A quoted glob picks every suite file it matches: `npx omega test "test/**/*.rules.test.js"`. It reaches into `node_modules` only when it spells `node_modules`, and follows a link only among the folders before its first glob character. A path that exists as typed is that path, even when its name holds a glob character.
  - Every other command that takes a path reads it the same way ([devkit/index.md](../devkit/index.md), `src/typed-path.js`).
- A path or glob that picks no suite ends the run on 1 before anything builds or boots: `No test file matches "<as typed>".` When the same text matches from a covered `test/` folder or the folder holding it, the line adds `Did you mean "<the right path>"?`.
- A run with no path whose chosen scopes hold no test file says so, `The brand scope holds no suites under <folder>: nothing ran there.`, and ends on 1 before anything builds or boots. With one scope empty and the other not, the other runs and answers its own code.
- `--extended` and `--lane=<name>` stay and set what they set; the tee to `logs/test.log` stays.
- A verb's own flags are taken everywhere, since a brand root hands its flags to every target: the backend's `--key`, `--webhook-key` and `--continue`. The whole list is devkit's `src/test/run-flags.js`. Web's test build reads only the saved translations, so it takes no `--cached-only` ([translation.md](translation.md#the-one-cached-call-translatecached)).
- Refused by name, and nothing runs:
  - every prefix word (`brand:`, `project:`, `framework:`, `mgr:`, `omega:`, `full:`, `desktop:`, `extension:`, `web:`, `backend:`), with a line naming `--scope`;
  - any flag off that list, so a mistyped one never runs everything: `omega test refuses --fliter: ...`. The gone `--layer`, `--reporter`, `--isolation`, `--root`, `--log`, `--offline` and `--seed-campaigns` are among them;
  - `--filter <text>` with a space, a bare `--filter` and an empty one, `--filter needs a text`; a second one, `--filter is given once`. `--pool` reads the same way, `--pool needs a number`;
  - a `--pool` that is no whole number from 1, or wider than 1 on backend, desktop or extension;
  - an unknown `--scope` value, naming `brand`, `framework` and `all`; `--target` outside a brand root; `--scope` in a framework package's own run.
- A refusal of a flag or a word ends on the usage line, `RUN_USAGE` in that file.

## How a scope runs

- Every verb runs through `runScopes` in `@omega.js/devkit/test/run-kit`: the typed paths checked against each scope's suites by their real paths, then the verb's once-per-run work, then each scope's `test/_init.js` setup, then each scope on the kit's runner, brand first.
- The `brand` scope starts the kit's runner in the target root.
- The `framework` scope starts it in the framework's own package folder (the monorepo copy, or the installed one under `node_modules`), with the target's root in `OMEGA_TEST_TARGET_ROOT` (`TARGET_ROOT_ENV`) and the run's facts in `OMEGA_TEST_RUN`.
  - The kit reaches no suite file under `node_modules` from the target, so the runner starts where the suites are and reads the target from the environment.
  - It works from a published install as from the monorepo: web, backend, desktop and extension ship `test/`, and devkit's vendor step seeds `dist/vendor/` from what that shipped `test/` requires.
- A framework suite that asserts what only the framework's bundled fixture has skips on a real target through `fixtureOnly()` from the framework's door (desktop and extension), saying why, and never fails there.
- A custom target owns no framework suites: its `brand` scope runs its own `npm test` with the paths and the `--filter` passed on, its `framework` scope says it has none and runs nothing, and its `all` is its `brand`.
  - A script chaining several runs fails when any of them counts a failure, whatever it exits on.
  - A `--filter` that matches no case there is a miss, as on a framework target ([below](#brand-root-cp94b)).
- The suites read the developer's environment: `omega test` sets no color variable in it. The runner's own lines are painted as they print, at a terminal or under `FORCE_COLOR=1`, which paints them through a pipe too.
- A run a stop signal ended (Ctrl+C, a supervisor's stop, a closed terminal) exits 128 plus the signal's number, as the kit's does: 130, 143 or 129.
  - The first one, in any step from the build or the boot on, ends what the run has running and tears down what it booted. A teardown that fails says so and changes no code.
  - A second ends it at once: one that comes more than 250 ms after the first one's handler has ended, since npm sends each more than once.
  - A run ended by force (a SIGKILL, a crash) leaves nothing either, the target's run and its emulator under a brand's `omega test` among it ([devkit/index.md](../devkit/index.md#a-forced-end)).

## A framework's own suite: the monorepo root

A framework's own suite runs from the **monorepo root**: a path picks its package, and the `--target=` picker a brand root has picks a whole one ([#863](https://github.com/omegajs-dev/omega/issues/863)):

| At the monorepo root | Runs |
|----------------------|------|
| `npx omega test packages/backend/test/rules` | that folder, in the backend package |
| `npx omega test packages/extension/test/build/commands/dispatch.test.js` | that file, in the extension package |
| `npx omega test --target=desktop,extension` | both suites, in the registry's target order, stopping at the first failure |

- Pickable: the framework packages whose own `test` script runs their `./cli` file (backend, desktop and extension), by a path into one, or by dir name or `@omega.js/` name. A path outside the packages `--target=` names matches nothing.
- Each package's own CLI runs in the package dir, handed the flags as typed and its paths spelled from there. In the package itself that is `npm test -- test/rules`. A package's own run refuses `--scope`: it runs its own `test/`.
- Web is no pick: its own suite is the kit's runner, so `--target=web`, or a path into it, refuses naming `npm test --workspace packages/web`, the form a verb typed inside `packages/web` prints too. Any other package a token or a path names refuses the same way, with its own `npm test --workspace` form. A path holding both kinds (`npx omega test packages`) runs the pickable ones and names each other package with that form.
- No path and no `--target=` refuses and prints both forms: the monorepo has no "all", its whole battery is root `npm test`. An unknown token refuses listing the packages. The manager is no pick (its CLI's `test` is the brand fan-out); its suite is its `npm test`.
- Framework source is never a target: `omega test` inside `packages/<framework>` or `packages/manager` refuses and prints this root form, its paths spelled from the root. The picker runs each package's own CLI file directly, never the dispatcher.

- **The package's own run**: inside a framework package itself (cwd package name === the framework, which is where the picker runs each suite), a run of backend, desktop or extension is the framework's own `test/`, against the package's fixture project.
  - Each of those three packages' own `npm test` calls its CLI file directly (`node dist/cli-run.js test`; backend `node dist/cli/run.js test`), at pool 1.

## The sandbox brand's backend

- The sandbox brand's `npm test` is a bare `omega test`: its `test/e2e` suite, then its backend target's own suites and its web target's smoke ([brands/sandbox-brand/package.json](../../brands/sandbox-brand/package.json)), which root `npm test` starts as a workspace package.
- The framework's own suites run against that same target from backend's own `npm test`, also a workspace package of root `npm test` ([backend/test-framework.md](../backend/test-framework.md#self-test-the-packages-own-suites)).

## Per-framework notes

- **web**: `omega test` in a target runs the production build (a path run too), awaits each chosen scope's `test/_init.js` `setup()` once, then starts the kit's runner over each scope: every suite file in its own process, several at once, one totals line ([web/test-framework.md](../web/test-framework.md)).
  - The smoke cases are the scaffolded `test/smoke.test.js`, one `smokeCases()` call: pages rendered, themed 404, the main bundle on disk, every internal link and picture resolving ([#430](https://github.com/omegajs-dev/omega/issues/430)) and the four audit scans of the same dist ([#468](https://github.com/omegajs-dev/omega/issues/468)).
  - A path run runs what it names alone, so `test/build` runs that folder and no smoke case.
  - `--extended` sets `TEST_EXTENDED_MODE=true` for the run and prints the shared warning, through devkit's `startExtendedMode`.
  - @omega.js/web's own run is `npm test` in `packages/web` (`workkit test test`); a target reaches the same suites with `--scope=framework`.
- **backend**: `omega test` in a target stages it, checks the paths before anything boots, boots or adopts the emulator, seeds it and runs each `test/_init.js` `setup()` once, then starts the kit's runner over each scope one file at a time (`--pool=1`) ([backend/test-framework.md](../backend/test-framework.md#the-runner)).
  - A suite reaches the run through `emulator()` from `@omega.js/backend/test`: `http` (`http.as('<persona>')`), `accounts`, `firestore`, `rules` and the rest, built once per file from the facts the verb wrote (`OMEGA_TEST_RUN`).
  - A plain run arms the connect trap, so a suite reaches loopback (the emulator) and nothing past it (`--extended` and `--lane=` stand it down). A custom-server backend runs the same suites with no emulator boot, health check or account setup ([docs/backend/index.md](../backend/index.md)).
  - @omega.js/backend's own suite is `npm test` in `packages/backend`, every own suite against the sandbox brand's backend target. An opened `--lane=<name>` is the framework scope, its suites the framework's.
- **Every framework's shipped suites reach the framework through `dist/`** (the built copy of `src/`, which does not ship) and the vendored devkit, config and account under `dist/vendor/` (those packages never publish).
  - Devkit's vendor step (`tools/vendor.js`) seeds `dist/vendor/` from the package's shipped `test/` too, so every vendored module a suite requires by path is there in a published install.
  - Every framework's `suite-portability.test.js` (backend and web `test/package/`, desktop and extension `test/build/package/`) runs devkit's `portabilityBreaks` over its own `test/`, so the build fails the day a suite reaches for `../../src/…`, an unshipped path or a devDependency.
  - A table one framework's suite shares with an internal package's suite lives in that package's `src/` and reaches the suite vendored (`dist/vendor/config/test/brand-host-cases.js`), never by a path into the package's own `test/`.
- **desktop and extension**: the folder names the layer (`test/build/`, `test/main/`, `test/renderer/`, `test/boot/` on desktop; `test/build/`, `test/background/`, `test/view/`, `test/boot/` on extension), and the call a file makes decides where it runs: plain Node, or `inApp(layer, ...)` inside the app.
  - `omega test` does the run's once-per-run work before the runner: desktop stages and builds the boot app only when a chosen scope's selected paths hold a `test/boot/` suite (a run with no path selects each scope's whole `test/`); extension finds the built extension. Both write it to the run's facts.
  - A normal desktop run keeps every app it starts on this machine: Chromium by devkit's offline switch, the main process by the connect trap ([desktop/test-framework.md](../desktop/test-framework.md#extended-vs-normal-mode)).
  - The framework's own `boot/` suites run under `--scope=framework` too: each case that asserts the bundled fixture skips through `fixtureOnly()`, and the rest run against the target's own app.

## Brand root (cp94b)

- At a **brand root** (a directory carrying `config/omega.json5` with no framework declared nearer), every framework's `omega` bin hands over to `@omega.js/manager`: the omega-bin dispatcher detects the brand the same way it detects targets (nearest context wins, walking up; the rule twins `@omega.js/config`'s `resolveBrandRoot`).
- The manager's `test` command reads the same flag set (`readTestArgs(options, 'root', null)`), refusing what a target refuses before any target runs ([#985](https://github.com/omegajs-dev/omega/issues/985)), a `--lane` with no name included.
  - Two values are left to the targets: a `--pool` wider than 1, which a target that cannot take it refuses (below), and the name of a `--lane`, which a target whose framework does not declare it steps aside from.
- First the brand's own `test/e2e/` suites run on the kit's runner, one file at a time (each boots a whole stack): all of them on a run with no path and no `--filter`, or the ones a path picks. A run with `--target`, `--lane` or `--scope=framework` skips them, and a `test/e2e/` holding no suite runs nothing.
- Then it fans out over the picked targets; with paths, only over those a path reaches.
  - Each target runs its own `npm run test` with `cwd` = the target dir; a framework target's script is `omega test`, so it hears the scope, its paths and every flag the root does not own after `--`.
  - A brand-owned script (a custom target's) is that target's `brand` scope and hears only its paths and the `--filter`. Its runner decides what a test file is, so any path that exists in the target reaches it, and a glob hands it the suite files it matches.
  - Each path is typed from the brand root and handed over spelled from the target's folder.

| At the brand root | Runs |
|-------------------|------|
| `npx omega test` | the brand's `test/e2e/`, then every target's own `test/` |
| `npx omega test --scope=framework` | every framework target's framework suites, against that target |
| `npx omega test --scope=all` | both, each target's own first |
| `npx omega test targets/backend/test/routes/x` | the backend target alone, that folder |
| `npx omega test targets/web` | the web target alone, its whole `test/` |
| `npx omega test test/e2e/checkout.serial.test.js` | that file of the brand's own lane, and no target |
| `npx omega test "targets/*/test/build/**/*.test.js"` | the files it matches, in each target that has one |
| `npx omega test --target=desktop --scope=framework` | ONLY the target named `desktop`, its framework suites |

- The manager checks every path with the helper the targets use before any target starts. A path nothing runs ends the run on 1, one `No test file matches "<as typed>".` line per path in its own log tag.
  - That holds beside a path that would run: a mistyped path next to a real one is still a typo.
  - A path that exists in a target that steps aside (no `test` script, no such lane, a brand-owned script on a `--lane` run) is named with that reason instead: `Nothing runs "<as typed>": <target> steps aside, <why>.`
  - `--target=` still narrows, so a path outside the picked targets matches nothing.
- A `--filter` that matches no case in a target is a **no-op there, not a failure** ([#814](https://github.com/omegajs-dev/omega/issues/814)).
  - The manager sets `OMEGA_TEST_FANOUT=1` on every run it starts, and a run that selected nothing answers with the distinct `NO_MATCH_EXIT_CODE` (3) instead of 1 (both in `@omega.js/devkit/test/scope`).
  - A brand-owned script's runner is the kit's, which exits 1 on such a filter, so the manager hands it the two files a kit root run hands a package: `WORKKIT_TEST_NO_MATCH` and `WORKKIT_TEST_SUMMARY`. The no-match line is a miss, unless a count says some run of the script matched, so a failed case is never hidden behind a miss.
  - It counts those as misses and fails only when every run missed: `No case matches "<text>" in any target.` A run typed in a target's own folder, with no signal, exits 1.
- A framework target that holds no test file answers the same code: it prints its line, builds nothing and steps aside, named in the summary (`⊘ web (holds no suites)`). When every target that ran answered it, the run exits 1: `No target holds a test file.`
- Targets run **sequentially** with streamed output; any failing target makes the whole run exit 1 (per-target summary at the end). A stop signal, sent to the brand root alone too, is passed on to the running target and waited out, then ends the walk with its own code: no later target starts and nothing is left running.
- **Every test flag the root does not own reaches the targets**, after the script's `--`: `--scope`, `--filter`, `--pool` and `--extended` reach every framework target, and `--lane=<name>` the targets whose framework declares that lane ([#775](https://github.com/omegajs-dev/omega/issues/775)).
  - The root consumes only the picker, and refuses any flag no run takes by name before any target runs.
  - A `--pool` wider than 1 is refused by a backend, desktop or extension target it reaches, so pick the web targets beside it: `npx omega test --target=web --pool=4`.
  - The brand's e2e lane reads the `--filter` beside a path that picks it, and none of the others.
- Other manager commands ride the same handoff: bare `omega` at a brand root prints help and runs nothing, `omega onboard` reaches the wizard, and `omega deploy` is the brand-root deliberate-deploy fan-out (docs/shared/deploys.md).

## CI runner notes

- **The pull request gate is the workkit kit's caller.** `.github/workflows/workkit-checks.yml` is the kit's file, and its standards step rewrites it at every session start, so no edit to it survives. Its `checks` job calls the kit's reusable `ci.yml`, whose steps, and when it skips the suite, the kit's `docs/project-state.md` states.
- **The caller's `release` job makes the GitHub releases.** On a push to `main` it calls the kit's reusable `release.yml`, which makes the GitHub release, and with it the `v<version>` tag, of each `chore(release)` commit the push brings; a pull request never runs it. The release runbook: [publishing.md](publishing.md).
- **Omega's own CI setup is four `hooks.beforeInstall` entries in `.workkit/settings.json`**, run in order through `bash` from the repo root before the install; the first failure fails the job and names the command. A setup step omega needs in CI goes there, never into `workkit-checks.yml`.
  1. `FUNCTIONS_DISCOVERY_TIMEOUT=120`, appended to `$GITHUB_ENV`: the backend suite's emulator function workers need the longer discovery leash on a 2-core runner.
  2. `firebase-tools` at its pinned version, installed globally, for the emulators.
  3. Java 21 on the path: `JAVA_HOME` set from the Java 21 the runner image ships (`$JAVA_HOME_21_X64`), its `bin` added through `$GITHUB_PATH`. An image without it fails the entry by name.
  4. `mkcert` from apt, a machine prerequisite of the devkit, backend and web suites (the kit's runner, above).
- **Root `npm test` on a CI run is the same `workkit test --pool=1`**, and every end-to-end file skips itself there, as devkit's one check `isCI` decides it (`CI` or `GITHUB_ACTIONS` at `'true'`, [devkit/index.md](../devkit/index.md)), through `e2eSkipReason` in `@omega.js/devkit/test/e2e-harness`.
  - So a CI run is the root's own guards, the corpus and the publish rehearsal, then every package and the sandbox brand; the end-to-end files share emulators and ports and stay a developer machine's.
- **Omega's CI is the kit's checks alone.** No workflow of omega's own runs a suite; a step omega needs goes into `.workkit/settings.json`, and a check into a root suite.
- **The caller's jobs set no `env` block**, and the kit's suite job holds the one time limit. A value the suite needs goes through a setup entry and `$GITHUB_ENV`.
- **npm 11 script-approval gating skips dependency postinstalls on CI runners.** If a native-postinstall dep (electron, canvas, sharp, puppeteer's Chrome) is ever needed in CI, this gating is the first suspect: add its install command to `hooks.afterInstall` rather than disabling the gate.
