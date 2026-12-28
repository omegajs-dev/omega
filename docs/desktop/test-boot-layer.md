# Test Framework: Boot Layer

- The `boot` layer runs against the consumer's **actual built `main.bundle.js`**: the real production main entry, loaded exactly as `electron .` loads one. It replaces shell-level `npm start && sleep 12 && kill` smoke tests with deterministic, event-driven pass/fail.
- The build and the boot happen in a **staged app root of their own**, `<project>/.omega/test-app/` (gitignored), never the project's `dist/`, which belongs to the `npm start` watcher ([Isolated build output](#isolated-build-output)).

## When to use it

| Layer | What it tests | Speed |
|---|---|---|
| `build` | Plain Node: config parsing, util fns, schema validation | Fast (ms) |
| `main` | @omega.js/desktop lib code in isolation (storage, ipc, tray, ...) inside the harness app | One launch per `inApp` call |
| `renderer` | Inside a hidden window on the harness page | One launch per `inApp` call |
| `boot` | The **whole boot integration**: the consumer's main.js, `omega.initialize`, live state | One build per run, one launch per `inApp` call |

- Use `boot` for tests that verify **integration** rather than unit behavior:
  - Does the consumer's `src/main.js` actually wire up correctly?
  - Did config flow from JSON5 through `omega.config` to the tray titles?
  - Did `src/integrations/{tray,menu,context-menu}/index.js` load, and is the menu rendered with the expected ids?

## Test shape

```js
// test/boot/app-boots.test.js (consumer-side)
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('consumer boot smoke', () => {
  inApp('boot', ({ test, omega }) => {
    test('omega initialized end-to-end', () => ({
      initialized: omega._initialized,
      hasConfig: Boolean(omega.config),
    }), (value) => assert.deepStrictEqual(value, { initialized: true, hasConfig: true }));

    test('tray + menu rendered', () => ({
      trayOpen: omega.tray.has('open'),
      menuRendered: omega.menu.isRendered(),
    }), (value) => assert.deepStrictEqual(value, { trayOpen: true, menuRendered: true }));
  });
});
```

- A boot case is `test(name, [options], run, check)`, as on every in-app layer ([test-framework.md](test-framework.md#in-app-cases-inapplayer-options-fn)).
- `fn` is sent into the booted app's main process as text, so it reaches only what it is handed, never a closure over the test file. Beside `{ test, before, after, steps, waitFor, thrownBy }` it is handed:

| Helper | Description |
|---|---|
| `omega` | The fully-initialized live main-process instance, the same one your consumer code uses. |
| `projectRoot` | Absolute path to the consumer project root (its `src/`, `config/`, and the `dist/` a boot run must never write). |
| `appRoot` | Absolute path to the staged app root Electron booted, `<projectRoot>/.omega/test-app`. Assert on built artifacts here (`<appRoot>/dist/main.bundle.js`), not under `projectRoot`. |
| `frameworkDistRoot` | Absolute path to `<@omega.js/desktop>/dist`, where the harness and the framework's test utilities live. |
| `distSnapshotBefore` | Fingerprint of `<projectRoot>/dist` taken before the test build, for the isolation assertion below. |
| `require` | Node's `require`, in the app's main process. |

## How it works

1. **Once per run, before the runner starts**, `omega test` builds the app when the run selects a `test/boot/` suite, a run with no path when a chosen scope holds one ([src/test/runners/boot-app.js](../../packages/desktop/src/test/runners/boot-app.js)).
   - It stages `<projectRoot>/.omega/test-app`, fingerprints the project's `dist/`, and builds into the staged `dist/`.
   - It writes the answer to the run's facts as their `boot` entry (`const { boot, done } = await bootFacts(root)`, `done` removing the build's links after the run): the roots, the fingerprint and the Electron binary, or `{ skip }`, or `{ error }`.
   - With no Electron, or no `test/boot/` suite selected, the entry is `{ skip }` and every boot case and `secondLaunch()` case reports skipped with the reason. A failed build is `{ error }` and fails every boot case with it.
2. **Per `inApp('boot', ...)` call**, the drive ([src/test/runners/boot.js](../../packages/desktop/src/test/runners/boot.js)) writes a spec file (the payload, the helpers, the `view`, the roots) and spawns a real Electron on the staged app: `electron <projectRoot>/.omega/test-app`, an app dir whose `package.json` `main` is the built bundle.
3. It sets three env vars on the launch:
   - `OMEGA_TEST_BOOT=1`: the gate;
   - `OMEGA_TEST_BOOT_HARNESS=<frameworkDistRoot>/test/harness/boot-entry.js`;
   - `OMEGA_TEST_BOOT_SPEC=<the spec file>`.
4. @omega.js/desktop's `main.js` boots normally; once `omega.initialize()` resolves under `OMEGA_TEST_BOOT=1`, it hands the instance to [harness/boot-entry.js](../../packages/desktop/src/test/harness/boot-entry.js).
   - The harness waits up to 3s for the main window, runs the payload in this main process (or in a view, below), and writes one kit event line per case on stdout.
5. The harness ends the run itself with `endRun` (`src/utils/end-run.js`): it flushes stdout and stderr, runs the `exit` listeners and ends the process at once. **No sleep, no kill, no wait on Electron's shutdown work.**
   - It first gives up Electron's single-instance lock (`app.releaseSingleInstanceLock()`), which deletes the lock's `scoped_dir` folder in the temp folder at once and waits on nothing.
   - A harness that cannot start writes its error on stderr and exits 1, and every case it never reported fails.

## Views in this lane

- `inApp('boot', { view: '<name>' }, fn)` runs in that view of the booted app: after boot, `boot-entry.js` opens the view in a real window of the app (through its own window manager, hidden), runs the payload in the page with `page` as its `window`, and destroys the window.
- So the page carries the project's real preload, the booted main process's real IPC handlers, and the real config ([test-framework.md](test-framework.md#testing-your-own-views)).
- A view the build does not carry fails every case of the call, naming the view and the file it expected.

## Two launches

- `secondLaunch({ afterLine, env })` from `@omega.js/desktop/test` tests what happens when the app is launched while a copy already runs. It is a Node helper, called in a suite's `before`; its cases run in Node.
- It launches the run's built app with no harness (the primary), and once a line on its stdout holds `afterLine`, launches it again (the duplicate). `env` is optional and joins both launches' environment.
- The duplicate keeps the testing userData (`OMEGA_TEST_KEEP_USERDATA=1`), so its boot never wipes the lock the primary holds.
- It answers `exits`: one `{ role, code, signal }` per process that exited on its own, in exit order, `role` being `'primary'` or `'duplicate'`.
  - A process still running when the idle budget ends is ended and left out, so a launch that stalls shows up as a missing entry.
  - A primary that never prints `afterLine` inside the budget throws, naming the line and the last `runtime.log` line, and the `before` fails every case.
- The framework's own two-launch suite is [test/boot/launch/second-instance-quit.test.js](../../packages/desktop/test/boot/launch/second-instance-quit.test.js). Its primary is the bundled fixture with no window open (`OMEGA_TEST_FIXTURE_WINDOWLESS=1`), whose `second-instance` listener (`OMEGA_TEST_FIXTURE_QUIT_ON_FORWARD=1`) calls `omega.quit()`.

## Running

```bash
# Every suite, the boot folder included
npx omega test

# The boot folder only
npx omega test test/boot
```

- The booted app's own stdout lines pass through to the run's output as they come.
- After 60s with no case event (`OMEGA_TEST_BOOT_TIMEOUT_MS` overrides), plus the longest case limit (30s when no case states one), the app is ended. A case still waiting fails naming the last `logs/runtime.log` line; with every case reported, one gray line says the app went idle, and nothing fails.

## Isolated build output

- `npm start`'s watcher owns `<project>/dist/`. A boot build there would interleave writes with a running dev app, and either side could load a half-written bundle, so the boot build gets its own output.
- **The seam** is [src/utils/dist-root.js](../../packages/desktop/src/utils/dist-root.js): every gulp task resolves its output through it, and `OMEGA_BUILD_OUTPUT` (absolute, or relative to the project root) redirects the whole build.
- **The staged app root** is `<project>/.omega/test-app/`, built by `stageTestApp()` in [src/test/runners/boot-app.js](../../packages/desktop/src/test/runners/boot-app.js):

| Entry | What it is |
|---|---|
| `package.json` | The project's own, verbatim except `main`, pinned at the test build's bundle, so Electron derives the same app name and version a real boot does. |
| `dist/` | The isolated build output. `<appRoot>/dist/views/*`, `<appRoot>/dist/preload.bundle.js` and the tray icon lookup resolve against it with **no runtime change**. |
| `src`, `config` | Symlinks back to the project's, so runtime lookups against `app.getAppPath()` still find the consumer's real files. |

- `package.json` and the symlinks are restaged on every run, and the staged `dist/` is cleared before each build (kept only under `OMEGA_TEST_SKIP_BUILD`). `node_modules` resolution still walks up into the project's.
- The isolation promise is about `dist/`: a boot run still appends to the project's gitignored `logs/`.
- The regression is covered end to end: the verb fingerprints `<project>/dist` before the build, and [test/boot/build-isolation.test.js](../../packages/desktop/test/boot/build-isolation.test.js) re-fingerprints it from inside the booted app and asserts nothing was touched.

## Prerequisites

- **The verb always rebuilds the bundle first**, through the same gulp pipeline `npm run build` uses, so tests never see stale code.
- `OMEGA_TEST_SKIP_BUILD=1 npx omega test test/boot` opts out where a build already ran in a separate step: boot then runs against whatever is in `<project>/.omega/test-app/dist/`.
  - With no bundle there the run **fails loudly** rather than falling back to the project's `dist/`: an absent test build means the promised build never ran.

## The package's own run (the bundled fixture)

- `npm test` in @omega.js/desktop runs the package's own `test/`, its boot suites included, against the **bundled fixture** under `src/test/fixtures/consumer-app/`: [src/commands/test.js](../../packages/desktop/src/commands/test.js) sets `OMEGA_TEST_BOOT_PROJECT` to it.
- A target's `npx omega test --scope=framework` runs the same boot suites against the target's own app. Each case that asserts what only the fixture holds skips there through `fixtureOnly()`, and the rest run ([test-framework.md](test-framework.md#where-suites-live)).

### The bundled fixture

- `src/test/fixtures/consumer-app/` is a minimal, committed @omega.js/desktop consumer (source only):
  - `config/omega.json5`: a fake brand (`desktop-fixture`), `releases.enabled: false` (no repo discovery during the build), an empty `cloud.config` (no Firebase hang).
  - `src/main.js` / `src/preload.js`: the one-line bootstraps a real consumer ships. `main.js` creates the `main` window (`show: false`) unless `OMEGA_TEST_FIXTURE_WINDOWLESS=1`, and under `OMEGA_TEST_FIXTURE_QUIT_ON_FORWARD=1` its own `second-instance` listener calls `omega.quit()`. Under `OMEGA_TEST_FIXTURE_LINKS` it runs the steps of a link suite ([Links into the app](#links-into-the-app)).
  - `src/views/main/index.html`, `src/assets/js/components/main/index.js`, `src/assets/scss/main.scss`: a real view, renderer and theme, so the bundle and sass tasks run exactly as for a consumer.
- **Runtime-only, gitignored**: before the build, the verb links `@omega.js/desktop` and `electron` into the project's `node_modules` only where the project's require climb cannot reach them. Inside the monorepo the bundled fixture reaches both through the workspace, so it gets no link.
  - Every link is **removed again when the run ends**: a link back at the package, inside the package, is a directory cycle a recursive walk loops on.
  - The rule is devkit's `linkFixtureDeps()` (`./test/fixture-links`), called from `prepareBootApp()` in [src/test/runners/boot-app.js](../../packages/desktop/src/test/runners/boot-app.js).
- The fixture is then built into a real `main.bundle.js` (under its own `.omega/test-app/dist/`) and booted: the boot smoke is [test/boot/consumer-app-boots.test.js](../../packages/desktop/test/boot/consumer-app-boots.test.js).

### Links into the app

- `OMEGA_TEST_FIXTURE_LINKS` holds, as JSON, the routes the fixture app adds and the links it sends itself through Electron's own `app`, the way macOS hands one over. The app tells what happened on stdout, one marked line each.
- What the app does with them is the suite's own file, `test/lib/_link-steps.js`. The switch names it under `file` and the app loads it at run time, so no built app holds it.

| Key | What it is |
|---|---|
| `routes`, `late` | the brand's routes: before the start, and batches from its `.then()` on |
| `sends` | links sent as `open-url`, `before`, `during` and `after` the start |
| `holds` | how many second launches must be heard before the start goes on |
| `protocols` | the brand's extra link types |
| `signIn` | an object: omega's own sign-in runs to its end, and with `press` the app starts one. The browser it opens and Google's answer to a token are stood in |
| `session` | `{ file, cloud, token }`: main keeps its real Firebase session in `file`, on the Firebase that `cloud` names, and signs in with `token` when one is given. A test run keeps none by itself |

- `linkApp(t, steps, { argv, windowless, closed })` in `test/lib/_link-app.js` launches the built fixture that way, on a data folder of the case's own.
  - It answers `reached(moment)`, `again(args)` (a second launch), `close()` (quits the app), `heard()` (each route that ran), `logged()`, the lines of its `runtime.log`, and `shown()`, those of the terminal.
  - `file` among the steps names a file of the suite's own, which the app loads in place of `_link-steps.js`.
  - `windowless: false` has the app make its main window, hidden. `closed`, the app of an earlier call, starts that one again on its own data.
- `openUrlRoad` and `launchRoad` in the same file are the desktop's two roads for omega's own list of link trips, `@omega.js/devkit/test/link-trips`. [test/boot/launch/link-launch.test.js](../../packages/desktop/test/boot/launch/link-launch.test.js) plays every trip on both.
- [test/boot/auth/restore.test.js](../../packages/desktop/test/boot/auth/restore.test.js) uses `session` to launch the app twice, the second time by a link, whose route has to find the person signed in. It runs on the Auth emulator, so it needs `firebase` and `java`.

### `OMEGA_TEST_BOOT_PROJECT`

| Env | Purpose |
|---|---|
| `OMEGA_TEST_BOOT_PROJECT` | Root of a project to boot instead of the run's own. Set to the bundled fixture when @omega.js/desktop tests itself; set it explicitly to boot a **real consumer** (e.g. `brands/playground-omega/targets/desktop`) from the package. |

## Limitations

- Each `inApp('boot', ...)` call is one launch of the built app, and its cases share that one `omega` instance; a variable in `fn` carries state across its cases.
- `fn` travels as text and runs inside the app: closures over the test file's outer scope **don't survive**, only the handed helpers and the app's globals.
- Real user input (clicking the tray, typing) is out of scope.
