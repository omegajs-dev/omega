# Test Framework

- @omega.js/desktop's own suites and every desktop target's suites run on the kit's test runner (`workkit test`, from the installed `workkit-core`), each suite file in its own process, one file at a time.
- A suite registers its cases with `describe` and `test` from the door `@omega.js/desktop/test` and checks with Node's own `node:assert/strict`: the kit's shape ([testing.md](../shared/testing.md)).
- A case that must run inside Electron is listed through `inApp(layer, [options], fn)`: it runs in the app and returns plain JSON, and its check runs in Node on that value.
- **The door ships its types**, so an editor completes every word it hands out, with `require` and with `import`.
  - It checks them too, an unknown layer or option of `inApp` an error as you type, in a file with `// @ts-check` on line 1 or a project with `checkJs` on.
  - Both need `@types/node` 22 or later, whose types the case functions keep.

## 🚫 NEVER mock: test against the real harness (HARD RULE)

- **Do NOT hand-roll fake/stub/mock objects**: no mock `omega`, fake `ipc`/`storage`/`window`/`tray`, stubbed `app`/`BrowserWindow`, or fake IPC channels. Every test gets the **real** framework context.
  - `test/build/` runs real @omega.js/desktop helper code in plain Node.
  - `inApp('main' | 'renderer' | 'boot', fn)` runs inside a **real spawned Electron process**, where the handed `omega` is the **real booted main-process instance**: real `omega.storage`, `omega.ipc`, `omega.tray`, `omega.windows`. Use them; exercise the code the way production does.
- **A pure function is called directly.** A function with zero I/O (config-defaults merge, icon-path resolver, schema validator, CLI alias resolver, a string transform) can be `require()`d and called directly with plain inputs: there is nothing to mock.
  - The moment a function touches `app.*` / `BrowserWindow` / `ipcMain` / `Tray` / the real bundle, it MUST run against the real harness in the layer that owns it, not a stub.
- **A normal run never calls a real external service**: the case gives its answer, or skips. `--extended` calls the real one ([Allowed stand-ins](../shared/testing.md#allowed-stand-ins), [Extended vs normal mode](#extended-vs-normal-mode)).
  - **Anything an extended test creates in a real external system MUST be cleaned up** by the test, in an `after` hook: external systems are not reset between runs.
- If you find yourself writing `const mockX = {...}` to satisfy code under test, STOP: use the handed `omega` (or its real sub-object), or, if the function is genuinely pure, call it directly with plain data.

- **What a test may replace is one list, shared by every framework**: [Allowed stand-ins](../shared/testing.md#allowed-stand-ins). On desktop that is mostly a call that would end the run (`app.quit`, an update's `installNow`), another operating system (`process.platform`, the signing tools), the developer's browser (`shell.openExternal`) and their keychain.
- If you can run it for real, you must. The list is no license to unit-test in isolation when an in-app layer would work.
- **A case about a quit does it for real**, through `heldQuit` of the framework's own `test/lib/_held-quit.js`: the quit runs, and is stopped at `will-quit`, its last step. `calledOffQuit` beside it is a quit that a window says no to.
  - It counts Electron's `app.relaunch` in its place, so a case about a relaunch never starts a second app.

## Test coverage: every surface gets a test (HARD RULE)

- A feature is not done when it works: it's done when every surface it exposes is covered in the layer that owns that surface.

| Coverage | Layer | Proves |
|---|---|---|
| **Logic** | `build` / `main` | The feature's functions do the right thing when called directly (the real booted `omega`, real storage, real IPC) |
| **UI** | `renderer` | The feature's interface is WIRED: a real event on the real DOM triggers the behavior and the visible result appears |
| **End-to-end** | `boot` | The feature survives in the consumer's actual built bundle |

- **Skipping a layer is the exception, not the default.** Skip one ONLY when the feature genuinely has no surface there: a pure build-time utility has no UI; a CSS-only tweak has no logic to call.
- Convenience is never a reason: logic tests prove the logic, UI tests prove the wiring (a button can come unhooked while every logic test stays green), boot tests prove the packaging. When in doubt, write the test.
- **Content gets no test, and neither does what omega makes from it**: [what needs no test in a brand](../shared/testing.md#what-needs-no-test-in-a-brand).

## Running tests

```bash
npx omega test                          # the target's own suites in test/
npx omega test test/build/config.test.js   # one file
npx omega test test/boot                # one folder
npx omega test "test/**/*.ipc.test.js"  # every suite file the quoted glob matches
npx omega test --filter="storage"       # only the cases whose name holds "storage"
npx omega test --scope=framework        # @omega.js/desktop's shipped suites, against this target
npx omega test --scope=all              # the target's suites, then the framework's
npx omega test --extended               # extended mode: real external APIs (also: TEST_EXTENDED_MODE=true)
OMEGA_TEST_BOOT_TIMEOUT_MS=120000 npx omega test   # an app launch's idle budget (default 60s)
```

- The flag set is the one every target takes ([testing.md](../shared/testing.md#the-flags)): a prefix word (`desktop:`, `framework:`, `full:`, ...) is refused naming `--scope`, and any flag no run takes by name. `--pool` takes only 1, since a suite file holds the app.
- A path is a suite file, a folder or a quoted glob, read from the folder the command runs in ([testing.md](../shared/testing.md#the-flags)); one picking no suite fails before anything builds, naming it, exit 1.
- One of @omega.js/desktop's own suites is named by where it is, with no `--scope`: `npx omega test ../../node_modules/@omega.js/desktop/test/build`.
- Under a brand fan-out the no-match code 3 answers a run whose `--filter` matched no case ([testing.md](../shared/testing.md#brand-root-cp94b)).
- `--lane` is refused for every name: desktop owns no lane.

### What a run does, in order

1. **It names `testing`** for the whole run (`OMEGA_ENVIRONMENT=testing`) and tees it to `logs/test.log` at the target root, ANSI-stripped and truncated per run.
2. **`ensureTarget`** heals the target's framework-owned files, as every verb does.
3. **The paths are checked** against each chosen scope, before anything builds ([`runScopes`](../devkit/index.md#test-modules-srctest)).
4. **The boot app is built**, once, when the run selects a `test/boot/` suite (a run with no path selects one when a chosen scope holds it): staged at `<project>/.omega/test-app/` and built there, never into the project's `dist/` ([test-boot-layer.md](test-boot-layer.md)).
5. **Each chosen scope's `test/_init.js` `setup()`**, awaited once (below).
6. **The run's facts** (the project root and the built app's `boot` entry) are written to one file named by `OMEGA_TEST_RUN`; every suite process reads them.
7. **The kit's runner** over each chosen scope, `--pool=1`: every in-app file launches its own app, so files never share one.

- The verb exits with the runner's code: 0 on a green run, non-zero on a failed case or a run error.
- In @omega.js/desktop itself, `npm test` (`node dist/cli-run.js test`) runs the package's own `test/` against the bundled fixture app (`npm test -- test/boot/theme.test.js` for one file).
  - That run boots the bundled fixture on a scratch machine home: the verb's `fixtureScratchHome` (`@omega.js/devkit/test/scratch-home`) takes an empty one before any config load, so the machine's brand list stays as it was. A consumer named in `OMEGA_TEST_BOOT_PROJECT` keeps the real home in the verb.
- Every suite file runs on a throwaway home of its own, taken by the test door; under the verb it starts with a copy of the verb's brand list ([testing.md](../shared/testing.md)).

### Extended vs normal mode

- Suites that hit a live backend (a real GitHub API call, a store publish) are gated behind **extended mode**: `npx omega test --extended` or `TEST_EXTENDED_MODE=true`.
- `TEST_EXTENDED_MODE` is the **shared, unprefixed env var across every OMEGA framework**: set on `process.env`, it reaches every suite process and every app it launches.
- A normal run never calls a real external service: the case gives its answer, or skips. `--extended` calls the real one ([Allowed stand-ins](../shared/testing.md#allowed-stand-ins)).
  - To skip, a Node case calls `t.skip('extended mode off')` when `TEST_EXTENDED_MODE` is unset; an in-app case returns early, or sits behind a `skip` option the app reads.
- **A normal run's Electron resolves no host but this machine.** Every launch, the `main` and `renderer` drives, the `boot` layer and `secondLaunch()` alike, takes devkit's `chromeArgs(env)` (`@omega.js/devkit/test/offline-args`, the switch every extension run's Chrome takes too) through `electronArgs` in `src/test/runners/app-child.js`.
  - Its one switch, `--host-resolver-rules`, refuses every host but `127.0.0.1` and `localhost`: a page's `fetch`, Electron's `net` module and a session's requests reach no live site, and a local server a case starts still answers.
  - An `--extended` run's Electron takes none, and reaches out.
- **The main process's own sockets are refused too.** Node's `http` and `fetch` do not go through Chromium's resolver, so every launch also loads the [connect trap](../backend/test-framework.md#the-connect-trap) (`-r`, `@omega.js/devkit/test/connect-trap-preload`) before the app's first line.
  - A Node call to any host but this machine fails with the code `CONNECT_TRAP`; a `fetch` rejects with that error as its `cause`. A local server or an emulator still answers.
  - An `--extended` run's app reaches out: the trap reads `TEST_EXTENDED_MODE` and stays off.
- So a plain `npx omega test` is fast and green offline; a warning prints when extended mode is on.
- Anything an extended suite creates externally is torn down in its own `after` hook: the harness only resets local Electron state between runs, never external systems.

### `OMEGA_ENVIRONMENT=testing`, the one input a test run names

- The verb names `testing` for the run, and every app it launches inherits it ([#817](https://github.com/omegajs-dev/omega/issues/817)); nothing writes over an explicit one, and the word a build baked into the artifact is the fallback for a packaged app, never an override ([#925](https://github.com/omegajs-dev/omega/issues/925)).
- That powers `omega.isTesting()` (and the build module's `isTesting()`), the helper everything in @omega.js/desktop checks when it behaves differently in tests:
  - `auto-updater` flips its idle threshold from 15min to 3s and its periodic tick from 60s to 500ms, and short-circuits the native install-prompt dialog.
  - **Every BrowserWindow surfaces stealth**: named windows through `window-manager._surface()`, raw `new BrowserWindow()` ones through a global `browser-window-created` hook in `main.js`. The recipe lives in `src/utils/stealth-window.js` ([windows.md](windows.md)).
    - A window shows INACTIVE (keyboard focus never leaves your editor), at opacity 0 and click-through; a raw window's `show()` reroutes to `showInactive()` and its `focus()` is a no-op. Synthetic input (`executeJavaScript`, `sendInputEvent`, CDP) still lands.
    - **`webContents.focus()` is suppressed separately** (a global `web-contents-created` hook): it reaches the native window directly and would make the invisible window key mid-typing.
    - Deliberately NOT `hide()`/`minimize()`: Chromium throttles an occluded window (`requestAnimationFrame` pauses, `document.visibilityState` flips to `hidden`), so tests would run a different runtime.
    - **`OMEGA_TEST_SHOW=1`** surfaces windows normally to watch a run live; the predicate is read per window.
  - **App-level activation is suppressed too (macOS).** Under the same predicate (`src/utils/test-stealth.js`: testing and `OMEGA_TEST_SHOW` unset), `main.js` and the test harness flip the app to the **accessory activation policy** (`app.dock.hide()`): no activation, no dock icon, no focus steal, windows rendering the same.
  - `main.js#initialize` isolates userData per environment: a testing run gets `<userData> (Testing)`, **wiped at boot** (`OMEGA_TEST_KEEP_USERDATA=1` skips the wipe). See [boot-sequence.md](boot-sequence.md).
    - Every app `omega test` launches has its userData in the project, `.omega/test-profile (Testing)` (`testProfile` in `src/test/runners/app-child.js`), so two projects' runs on one machine never wipe each other's.
  - **The main-layer harness exposes a CDP endpoint.** `src/test/harness/main-entry.js` appends `--remote-debugging-port=0` (loopback, OS-assigned) and publishes the port as **`process.env.OMEGA_CDP_PORT`** before the call runs, overwriting any inherited value. Pinned by `test/main/runner/harness-cdp.test.js`.
  - Other lib code branches on `omega.isTesting()` to suppress dock bounce, login-item changes and OS protocol-handler registration.
- A consumer's own runner names the same input (`"test": "OMEGA_ENVIRONMENT=testing vitest"`), and its code gates test-only behavior on `omega.isTesting()`.

## Where suites live

- **The framework's**: `packages/desktop/test/<layer>/<subject>/`, shipped in the published package, run by the package's `npm test` and by a target's `--scope=framework`.
  - `npm test -- test/build/commands/*` runs one subject ([the rule](../shared/testing.md#mirrored-suite-shape)). The subjects of each layer:
    - `build/`: `auth/`, `bundle/`, `commands/`, `config/`, `package/`, `runner/`, `runtime/`, `scaffold/`, `security/`, `signing/`, `styles/`, `updates/`;
    - `main/`: `auth/`, `links/`, `menus/`, `runner/`, `runtime/`, `startup/`, `updates/`, `windows/`;
    - `renderer/` and `boot/` hold their suites straight, but for `boot/auth/`, the account and the sign-in across the built app's windows and launches, `boot/launch/`, a start of the app and a second one beside it, and `boot/network/`, what a booted app may reach.
  - Support, not suites: `test/_in-app/` (the suites the in-app runner's own tests start). A helper goes in `test/lib/` and a fixture in `test/fixtures/`.
- **A target's**: `<target>/test/**/*.test.js`.
- The `.test.js` suffix is the discovery signal. A file without it is never a suite, nor is a `_`-prefixed file or folder at any depth, so a target's own `test/` may keep a helper beside the suites that use it (`test/main/_helper.js`).
- **A framework case that asserts what only the bundled fixture app has** skips on a real target through the door's `fixtureOnly()` (`fixtureOnly({ env })` reads another env's run facts), saying why, and never fails there:
  - a Node case: `test('...', { skip: fixtureOnly() }, () => { ... })`;
  - in-app cases: an in-app case's options are read inside the app, where a `renderer` or `boot` `fn` reaches no door, so fixture-only cases go in an `inApp` call of their own inside `describe('...', { skip: fixtureOnly() }, () => { inApp(...) })`. A `main` file runs that `describe` in the app too, and the app door's `fixtureOnly()` reads the same run facts as Node's, so both skip it alike.

## `test/_init.js`: pre-test lifecycle hook

- `omega test` loads an optional `test/_init.js` from each chosen scope and awaits its `setup()` **once, before the runner starts** (without the `.test.js` suffix it is never a suite). Every OMEGA framework shares the shape, through devkit's one loader (`@omega.js/devkit/test/init-hooks`).
- The file **is an ES module whose one default export is a synchronous factory**, `export default ({ projectRoot }) => ({ ... })`, returning an object whose `async setup({ projectRoot })` seeds any fixture a suite needs. A factory that returns a promise stops the run.
- There is **no `cleanup` hook** and **no `accounts` field**: tests clean up after themselves.
- A broken hook stops the run before any suite, on one line naming the file and the cause, and `omega test` exits 1: one that fails to load, a `module.exports` file or a default export that is not a function (`must be an ES module with one default export`), a factory that throws, returns a promise or returns a non-object, or a `setup` that throws.

```javascript
// <target>/test/_init.js
import fs from 'fs';
import path from 'path';

export default ({ projectRoot }) => ({
  async setup() {
    fs.mkdirSync(path.join(projectRoot, '.temp'), { recursive: true });
  },
});
```

## Layers

| Folder | The call | Where it runs | Use for |
|---|---|---|---|
| `test/build/` | none: plain Node | the suite's own process | CLI, package.json, config schema, gulp tasks |
| `test/main/` | `inApp('main', fn)` | the framework's harness app, main process | `omega.initialize()`, lib modules, IPC, windows |
| `test/renderer/` | `inApp('renderer', fn)` | a hidden window on the framework's harness page | `window.desktop.*`, the preload bridge, UI logic |
| `test/boot/` | `inApp('boot', fn)`, `inApp('boot', { view }, fn)`, `secondLaunch()` | the target's own built app: its main process, or one of its views | the real bundle end to end, your own views |

- The folder is a convention: the call a file makes decides where it runs.
- What `fn` is handed: `{ test, before, after, steps, waitFor, thrownBy }`, plus the layer's helpers:
  - `main`: `omega`, the harness's booted main-process instance, and `scratchDir()`, a new empty folder at each call that the runner removes when the `inApp` call ends;
  - `renderer`: `page`, the page's `window`;
  - `boot`: `omega` (YOUR booted instance), `projectRoot`, `appRoot`, `frameworkDistRoot`, `distSnapshotBefore` and Node's `require`; with a `view`, `page`.
- The list of each layer's helpers has one home, `src/test/drivers.js`.

## In-app cases: `inApp(layer, [options], fn)`

```js
// test/main/storage.test.js
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('storage (main)', () => {
  inApp('main', ({ test, after, omega }) => {
    after(() => omega.storage.clear());

    test('a stored value reads back', () => {
      omega.storage.set('greeting', 'hello');
      return omega.storage.get('greeting');
    }, (value) => assert.strictEqual(value, 'hello'));
  });
});
```

- **A case is `test(name, [options], run, check)`.** `run` runs in the app and returns plain JSON (facts, never a verdict); `check(value)` runs in Node with `node:assert/strict`, so a failing check fails the case with Node's message and diff. A case with nothing to check takes two arguments.
- **The value must be plain JSON.** A function, a symbol, a Map, a Set, a Date, any class instance, a cycle or a NaN fails the case naming its path (`value.items[2] is a Map instance`).
- **Where `fn` runs.** A `main` file loads whole inside the harness app, so code outside `fn` is reachable there; `renderer` and `boot` send `fn` into the app as text, so a case reaches only what it is handed and the app's globals.
  - In Node, `fn` is called once to list its cases: a helper read outside a case fails loudly there (`omega is reachable only inside a case`), and an `async` `fn` is refused.
- **Each `inApp` call launches its own app** at its first selected case, runs its `before` hooks, each case under its limit, then its `after` hooks, and reports each case by name in the kit's output.
  - A failed `before` fails every case; an app that ends early fails every case it had not reported.
  - An in-app case's limit is 30s unless its `timeout` option says otherwise; every launch has an idle budget, `OMEGA_TEST_BOOT_TIMEOUT_MS` or 60s on top of the longest case limit, so the launch takes nothing from a case's own limit. Past it the app is ended and its unreported cases fail naming the last `logs/runtime.log` line (with every case reported, the end fails nothing).
  - A Node case's limit is the kit's `CASE_TIMEOUT` (120000 ms); a file's process lives at most the kit's `SUITE_TIMEOUT` (600000 ms) unless the file states its own with `suiteTimeout(<ms>)` ([shared/testing.md](../shared/testing.md#mirrored-suite-shape)).
- **A flow of steps** wraps each case with `steps()`: `const step = steps(); test('...', step(() => ...), check)`. After a step fails, in the app or in its Node check, every later step of the flow is reported skipped, `an earlier step failed`.
- **Inside the app**: `waitFor(condition, { timeout, interval })` polls until the condition returns a truthy value; `thrownBy(fn)` answers the message `fn` throws (null when it returns, a promise for an async `fn`), for a case that returns it where Node would call `assert.throws`.
- **The app door.** Inside the harness app a `main` file's `require('@omega.js/desktop/test')`, or an ES file's `import` of it, answers the app door: `inApp`, `describe`, `steps` and `fixtureOnly()` (Node's answer, read off the same run facts). Every other export is a no-op there.
  - So in-app code that needs a devkit helper requires the vendored copy by path, `require('../../dist/vendor/devkit/test/free-port.js')`, never through the door.
- **The harness ends its run with `endRun`** (`src/utils/end-run.js`): it flushes stdout and stderr, runs the `exit` listeners and ends the process at once, never through Electron's `app.exit()`, which waits on the profile's shutdown work.
  - It first gives up Electron's single-instance lock (`app.releaseSingleInstanceLock()`), which deletes the lock's `scoped_dir` folder in the temp folder at once and waits on nothing; an end that skips Electron's cleanup would leave it behind.
- **A Node case beside them** takes the kit's helpers from the same door (`mkTmp`, `ownEnv`, ...), cleans up through `t.after(fn)`, waits through `t.waitFor` and skips through `t.skip(reason)`.

### Testing your own views

```js
// test/boot/main-view.test.js
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('the main view', () => {
  inApp('boot', { view: 'main' }, ({ test, waitFor }) => {
    test('the heading renders the product name', async () => {
      await waitFor(() => document.querySelector('h1'));
      return document.querySelector('h1').textContent.trim();
    }, (value) => assert.strictEqual(value, 'My App'));

    test('the preload reached the page', () => typeof window.desktop, (value) => assert.strictEqual(value, 'object'));
  });
});
```

- `inApp('boot', { view: '<name>' }, fn)` runs in `src/views/<name>/` of YOUR app, as built: the page carries the project's real `dist/preload.bundle.js`, the real IPC handlers of the booted main process and the real config.
- The window is created through the app's own window manager (hidden, no bounds persistence) and destroyed when the call ends; `page` is its `window`.
- `inApp('renderer', fn)` always means the framework's harness page; a `view` on any layer but `boot` is refused naming the option.
- A view that fails to load fails every case of the call, naming the view.

### Two launches: `secondLaunch()`

```js
const assert = require('node:assert/strict');
const { describe, test, before, secondLaunch } = require('@omega.js/desktop/test');

describe('a forwarded launch exits as a duplicate', () => {
  let exits;
  before(async () => { exits = await secondLaunch({ afterLine: 'main initialized' }); });

  test('the duplicate exits first, then the primary', () => {
    assert.deepStrictEqual(exits.map((exit) => exit.role), ['duplicate', 'primary']);
  });
});
```

- A Node helper, as backend's `emulator()` is: it launches the run's built app as a user would (no harness), and once the primary prints `afterLine`, launches it again ([test-boot-layer.md](test-boot-layer.md#two-launches)).
- On a run with no app to launch (no Electron), it throws, and the door's `test`, `it`, `before` and `beforeEach` turn that into a skip naming the reason, for that case and every later one in the file.

## Output

- The kit's runner prints each file's block whole (`▶ <file> (0.2s)`, a line per case, `✓`, `✗` or a skip with its reason), a failed case's message and diff under its line, then one totals line.
- Lines an app prints that are not case events pass through as they come.
- The whole run is teed (ANSI-stripped) to `<targetRoot>/logs/test.log`, truncated fresh on each run: grep it after a run instead of scrolling.

## Test harness internals (main and renderer)

- `src/test/runners/electron.js` is the `main` and `renderer` drive: each call writes a spec file and spawns its own Electron on the harness directory (`src/test/harness/package.json` names `main-entry.js`) with `OMEGA_TEST_SPEC` naming the file.
- `src/test/harness/main-entry.js` boots `omega` with `skipWindowCreation: true`, then removes the `window-all-closed` listeners, so a case that closes its last window does not quit the app mid-run.
  - For `main` it loads the suite file whole (CommonJS or ES), with the app door's global set and a module load hook answering the app door in place of `@omega.js/desktop/test`, so the call numbered in the spec runs its real `fn`.
  - For `renderer` it opens the hidden harness window and runs the payload in the page (`src/test/harness/window-run.js`); a page that fails to load or loses its renderer fails every case it has not reported.
- Every case event is one kit event line on stdout (the kit's `eventLine`, `__WORKKIT_TEST__`); every other line the app prints passes through.
- `ELECTRON_RUN_AS_NODE` is stripped from the spawn env (it would make Electron behave as Node).
- On a Linux CI runner every launch passes `--no-sandbox` (`electronArgs` in `src/test/runners/app-child.js`): Electron's SUID sandbox helper aborts where unprivileged user namespaces are restricted, and the app under test is a fixture.
- On Linux every launch calls devkit's `emptyCores()` first (`spawnApp`, the same file), so a page that crashes ends its run at once, named ([why](../devkit/index.md#test-modules-srctest)).
- **Consumer-scheme containment.** The consumer's `main.js` (where the real `protocol.handle('<brand.id>', ...)` lives) never runs in the harness, so a `brand://` load there would be handed to the OS, which could launch an installed copy of the app.
  - The harness registers a stub handler for the brand scheme on the default session, so a `brand://` load commits in-process as a blank page.
  - It denies the `openExternal` permission on the default session and every later one, so no navigation hands any scheme to the OS.
  - A suite that needs real `brand://` content belongs in `boot`; a `main` case that needs its own handler calls `protocol.unhandle(brand.id)` first.

## A test app opens nothing in the browser

- Both test entries, the harness of `main` and `renderer` and the boot harness, call `containOpenExternal()` (`src/test/harness/contain-open-external.js`) before any case runs.
- It replaces `shell.openExternal` in the app's main process: the call settles, nothing opens, and the app prints `Test run: not opened in the browser: <origin>`, the origin alone, since a path can carry a token.
- So a case that clicks the app's sign-in, account, tray or menu link never reaches the developer's real browser. No shipped app code changes.
- A case that checks the address swaps `shell.openExternal` for a recorder of its own, which hears it as before.

## A test run never touches the OS keychain, and a blocked boot reports

- The harness resolves auth persistence to the **`none`** strategy on every layer before any config is read: a brand that declares `omega.authPersistence: 'safeStorage'` still runs its tests with Firebase auth in memory ([#907](https://github.com/omegajs-dev/omega/issues/907)).
  - The boot layer spawns the raw, unsigned `Electron` binary, which carries no keychain ACL, so one read of the real keychain would park the run behind a macOS SecurityAgent prompt.
- On macOS every launch passes `--use-mock-keychain` (`electronArgs` in `src/test/runners/app-child.js`), under `--extended` too, so a suite that calls `safeStorage` itself reads Chromium's pretend keychain.
- The booted app reports the lane it runs in: the word baked into a production artifact no longer writes over the `OMEGA_ENVIRONMENT=testing` the launch names ([#925](https://github.com/omegajs-dev/omega/issues/925)).
- A boot that blocks before it reports is ended by the idle budget (above), and its cases fail naming the last `logs/runtime.log` line, instead of hanging `npx omega test`.

## See also

- [test-boot-layer.md](test-boot-layer.md): the boot layer, the staged app, the bundled fixture
- [docs/shared/testing.md](../shared/testing.md): the layered mantra, the flag set, the brand-root fan-out
- [docs/devkit/index.md](../devkit/index.md#test-modules-srctest): `inApp`, `runScopes` and the run's facts
