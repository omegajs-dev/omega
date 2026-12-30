# Test Framework

- @omega.js/extension's own suites and every extension target's suites run on the kit's test runner (`workkit test`, from the installed `workkit-core`), each suite file in its own process, one file at a time.
- A suite registers its cases with `describe` and `test` from the door `@omega.js/extension/test` and checks with Node's own `node:assert/strict`: the kit's shape ([testing.md](../shared/testing.md)).
- A case that must run inside Chrome is listed through `inApp(layer, [options], fn)`: it runs in the worker or a page and returns plain JSON, and its check runs in Node on that value. A boot case that drives the packaged extension from outside runs in Node through `extension()`.
- **The door ships its types**, so an editor completes every word it hands out, with `require` and with `import`.
  - It checks them too, an unknown layer, `context` or option of `inApp` an error as you type, in a file with `// @ts-check` on line 1 or a project with `checkJs` on.
  - Both need `@types/node` 22 or later, whose types the case functions keep, and `puppeteer`, whose types `extension()`'s pages and workers keep.

## Running tests

```bash
npx omega test                          # the target's own suites in test/
npx omega test test/build/config.test.js   # one file
npx omega test test/boot                # one folder
npx omega test "test/**/*.popup.test.js"   # every suite file the quoted glob matches
npx omega test --filter=messaging       # only the cases whose name holds "messaging"
npx omega test --scope=framework        # @omega.js/extension's shipped suites, against this target
npx omega test --scope=all              # the target's suites, then the framework's
npx omega test --extended               # extended suites against REAL external services (also: TEST_EXTENDED_MODE=true)
```

- The flag set is the one every target takes ([testing.md](../shared/testing.md#the-flags)): a prefix word (`extension:`, `framework:`, `full:`, `mgr:`, ...) is refused naming `--scope`, and any flag no run takes by name. `--pool` takes only 1, since each in-app call opens its own Chrome.
- A path is a suite file, a folder or a quoted glob, read from the folder the command runs in ([testing.md](../shared/testing.md#the-flags)); one picking no suite fails before anything runs, naming it, exit 1.
- One of @omega.js/extension's own suites is named by where it is, with no `--scope`: `npx omega test ../../node_modules/@omega.js/extension/test/build`.
- Under a brand fan-out the no-match code 3 answers a run whose `--filter` matched no case ([testing.md](../shared/testing.md#brand-root-cp94b)).
- `--lane` is refused for every name: extension owns no lane.

### What a run does, in order

1. **It names `testing`** for the whole run (`OMEGA_ENVIRONMENT=testing`) and tees it to `logs/test.log` at the target root, ANSI-stripped and truncated per run.
2. **`ensureTarget`** heals the target's framework-owned files, as every verb does.
3. **The paths are checked** against each chosen scope ([`runScopes`](../devkit/index.md#test-modules-srctest)).
4. **The built extension is found**, once ([test-boot-layer.md](test-boot-layer.md#extension-directory-discovery)), and written to the run's facts (`OMEGA_TEST_RUN`) beside the harness extension's folder and launch switches.
5. **Each chosen scope's `test/_init.js` `setup()`**, awaited once (below).
6. **The kit's runner** over each chosen scope, `--pool=1`: each file's Chrome never overlaps another's.

- The verb exits with the runner's code: 0 on a green run, non-zero on a failed case or a run error.
- A console line the worker or a page prints that is not a case event reaches stdout as it comes, tagged with where it came from (`[sw:log]`, `[page:error]`).
- In @omega.js/extension itself, `npm test` (`node dist/cli-run.js test`) runs the package's own `test/` against the bundled fixture extension (`npm test -- test/boot` for one folder).
  - That run is on a scratch machine home: the verb's `fixtureScratchHome` (`@omega.js/devkit/test/scratch-home`) takes an empty one before any config load, so the machine's brand list stays as it was. A consumer named in `OMEGA_TEST_BOOT_PROJECT` keeps the real home in the verb.
- Every suite file runs on a throwaway home of its own, taken by the test door; under the verb it starts with a copy of the verb's brand list ([testing.md](../shared/testing.md)).

## Layers

| Folder | The call | Runs in | Use for |
|---|---|---|---|
| `test/build/` | none: plain Node | the suite's own process | `build.getConfig/getManifest/getPackage`, CLI alias resolution, manifest validation, build helpers, `lib/*.js` utilities |
| `test/background/` | `inApp('background', fn)` | the harness extension's real MV3 service worker, via Puppeteer and CDP | background boot, Firebase auth wiring, messaging listeners, `chrome.runtime.onMessage` handlers |
| `test/view/` | `inApp('view', { context }, fn)` | a harness page: `context` is `'popup'` (the default), `'options'` or `'sidepanel'` | DOM bindings, the `omega` surface, @omega.js/client integration, popup and background messaging |
| `test/boot/` | `extension()` in Node, or `inApp('boot', { view }, fn)` | the **consumer's** packaged extension loaded unpacked; with a view, inside that built view | end to end: does the actual extension load, does the worker come up, your own views |

- The folder is a convention: the call a file makes decides where it runs.
- **One of the framework's own `test/build/` suites may run its real contexts too**, through `omegaExtension()` in [`test/lib/_omega-extension.js`](../../packages/extension/test/lib/_omega-extension.js), for a case about the framework and not about one built extension.
  - It bundles a scratch extension with a one-line entry per context through the real `bundle` task, loads it in Chrome, and answers `inWorker(fn, ...args)`, `openPage(t, context)` and `close()`. No host but this machine answers it.
  - It takes the brand's `url` and `cloud`, the `ports` its background talks to, and `top`, what the background file runs in place of `omega.initialize()`. For links it answers `visit(...)` (a page of the site in a tab), `stopWorker()`, `attachWorker()` and `workerLines()`.
  - `bundledTarget({ files })` also builds the pages when `files` holds a `src/views/<name>/index.html`. `openPage(t, 'views/<name>/index', { media })` opens one, and its `page` is puppeteer's own.
  - `built`, a folder of `bundledTarget()`, gives a case a Chrome of its own on a build its suite shares. `workerConsole()` answers the worker's lines with every object written out, so a case can look for a token in them.
  - [`test/lib/_identity-server.js`](../../packages/extension/test/lib/_identity-server.js) stands in for the auth emulator and the brand's API, for a case that signs its background in.
  - `test/build/runtime/omega.test.js` also boots the real Auth and Firestore emulators, for a page that follows its account. So the file needs `firebase` and `java`.
  - `test/build/runtime/messaging.test.js` sends messages between its real popup and its real worker.
- What `fn` is handed: `{ test, before, after, steps, waitFor, thrownBy }`, plus `page` (the page's `window`) on `view` and `boot`. The list has one home, `src/test/drivers.js`.
- `inApp('boot', ...)` always takes a `{ view }`: a boot file with no view runs in Node through `extension()`.

## NEVER mock: test against the real harness

- Every layer hands your test the **real** runtime, never a hand-rolled fake.
  - **No mock `omega`, no fake `chrome`/`browser` objects, no stubbed background or popup contexts.** `background` cases run inside a real MV3 service worker with the real `chrome.*` API; `view` cases inside a real Chromium page with the real DOM and real `chrome.runtime` messaging; `boot` loads the consumer's real packaged extension.
  - **Pure functions (zero I/O) are the only thing you call directly.** A regex map in `lib/*.js`, a string formatter, a config-shape validator: `require` it and assert on its output in a `test/build/` suite.
- **A normal run never calls a real external service** (Firebase, push, any network call): the case gives its answer, or skips. `--extended` calls the real one ([Allowed stand-ins](../shared/testing.md#allowed-stand-ins)).
  - To skip, a Node case calls `t.skip('extended mode off')` when `TEST_EXTENDED_MODE` is not `'true'`.
  - **Extended mode** (`npx omega test --extended` or `TEST_EXTENDED_MODE=true`) runs the same code against the **real** service. `TEST_EXTENDED_MODE` is the shared, unprefixed name across all OMEGA frameworks; the verb sets it for the run and prints the shared warning with the extension's two lines.
  - **Anything an extended test creates externally MUST be cleaned up by the test**, in an `after` hook. Leave no residue in the real backend.
- **A test run opens no outside page.**
  - A build made for testing opens no install page: the worker's install handler logs `Testing build, skipping install page` and opens no tab.
  - Every Chrome a normal run opens, the built extension's and the harness extension's alike, resolves no host but this machine (`127.0.0.1` and `localhost`), whatever the extension points at ([test-boot-layer.md](test-boot-layer.md#extension-directory-discovery)).
    - So a production build's install page reaches no live site, and a `background` or `view` case's fetch of an outside host fails. `--extended` leaves every host open.

- **What a test may replace is one list, shared by every framework**: [Allowed stand-ins](../shared/testing.md#allowed-stand-ins). On the extension that is mostly another browser (Firefox's `browser`), a gulp build the case only has to reach, and the stores and GitHub behind a publish. The door's `stubModule` is the one way to replace a module.
- If you can run it for real, you must.

## Test coverage: every surface gets a test (HARD RULE)

| Coverage | Layer | Proves |
|---|---|---|
| **Logic** | `build` / `background` | The feature's functions do the right thing when called directly (the real build module, real `chrome.*`, real storage and messaging) |
| **UI** | `view` | The feature's interface is WIRED: a real event on the real DOM triggers the behavior and the visible result appears |
| **End-to-end** | `boot` | The feature survives in the consumer's actual packaged extension |

- **Skipping a layer is the exception, not the default.** Skip one ONLY when the feature genuinely has no surface there. "The logic test already covers it" does NOT excuse the UI test: logic tests prove the logic, UI tests prove the wiring, boot tests prove the packaging.
- **Content gets no test, and neither does what omega makes from it**: [what needs no test in a brand](../shared/testing.md#what-needs-no-test-in-a-brand).

## `testing`: the environment a test run names

- `npx omega test` names the environment `testing` before any suite loads, through the one environment input ([shared/config.md](../shared/config.md)), so `isTesting()` answers true in the build module, in every Node suite and in every bundle a build case makes; a context in Chrome answers what its build baked. See [environment-detection.md](environment-detection.md).
- Another runner names it itself: `"test": "OMEGA_ENVIRONMENT=testing vitest"`.

## Where suites live

- **The framework's**: `packages/extension/test/<layer>/<subject>/`, shipped in the published package, run by the package's `npm test` and by a target's `--scope=framework`.
  - `npm test -- test/build/commands/*` runs one subject ([the rule](../shared/testing.md#mirrored-suite-shape)). The subjects of each layer:
    - `build/`: `auth/`, `bundle/`, `commands/`, `config/`, `package/`, `pages/`, `runner/`, `runtime/`, `scaffold/`, `styles/`;
    - `background/`, `view/` and `boot/` hold their suites straight.
  - Support, not suites: `test/lib/` (helpers) and `test/_in-app/` (the suites the in-app runner's own tests start). A fixture goes in `test/fixtures/`.
- **A target's**: `<target>/test/**/*.test.js`.
- The `.test.js` suffix is the discovery signal. A file without it is never a suite, nor is a `_`-prefixed file or folder at any depth, so a target's own `test/` may keep a helper beside the suites that use it (`test/build/_helper.js`).
- **A framework case that asserts what only the bundled fixture extension has** skips on a real target through the door's `fixtureOnly()`, saying why:
  - a Node case: `test('...', { skip: fixtureOnly() }, async () => { ... })`;
  - in-app cases: an in-app case's options are read inside Chrome, where `fixtureOnly()` cannot answer (it reads the run's facts in Node), so fixture-only cases go in an `inApp` call of their own inside `describe('...', { skip: fixtureOnly() }, () => { inApp(...) })`.

## `test/_init.js`: pre-test lifecycle hook

- `omega test` loads an optional `test/_init.js` from each chosen scope and awaits its `setup()` **once, before the runner starts** (without the `.test.js` suffix it is never a suite), through devkit's one loader (`@omega.js/devkit/test/init-hooks`).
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

## In-app cases: `inApp(layer, [options], fn)`

```js
// test/background/storage.test.js
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/extension/test');

describe('storage round-trip (background)', () => {
  inApp('background', ({ test, steps }) => {
    const step = steps();

    test('set returns', step(async () => {
      await chrome.storage.local.set({ k: 'v' });
      return true;
    }), (value) => assert.strictEqual(value, true));

    test('get returns the value just set', step(async () => (await chrome.storage.local.get('k')).k),
      (value) => assert.strictEqual(value, 'v'));
  });
});
```

- **A case is `test(name, [options], run, check)`.** `run` runs in Chrome and returns plain JSON (facts, never a verdict); `check(value)` runs in Node with `node:assert/strict`, so a failing check fails the case with Node's message and diff. A case with nothing to check takes two arguments.
- **The value must be plain JSON.** A function, a symbol, a Map, a Set, a Date, any class instance, a cycle or a NaN fails the case naming its path.
- **`fn` travels as text**, so a case reaches only what it is handed and the context's globals (`chrome`, `document`, `window`), never a closure over its file.
  - In Node, `fn` is called once to list its cases: a helper read outside a case fails loudly there, and an `async` `fn` is refused.
- **Each `inApp` call launches its own Chrome** at its first selected case, runs its `before` hooks, each case under its limit, then its `after` hooks, and reports each case by name in the kit's output.
  - A failed `before` fails every case; a worker or page that ends early fails every case it had not reported.
  - An in-app case's limit is 30s unless its `timeout` option says otherwise.
  - A Node case's limit is the kit's `CASE_TIMEOUT` (120000 ms); a file's process lives at most the kit's `SUITE_TIMEOUT` (600000 ms) unless the file states its own with `suiteTimeout(<ms>)` ([shared/testing.md](../shared/testing.md#mirrored-suite-shape)).
  - No puppeteer installed, or (on `boot`) no built extension, reports every case skipped with the reason.
- **A flow of steps** wraps each case with `steps()`: after a step fails, in Chrome or in its Node check, every later step of the flow is reported skipped, `an earlier step failed`.
- **Inside Chrome**: `waitFor(condition, { timeout, interval })` polls until the condition returns a truthy value; `thrownBy(fn)` answers the message `fn` throws (null when it returns, a promise for an async `fn`).
- **`background`** attaches the harness's LIVE service worker, releasing a restarted worker's start pause and probing `chrome.runtime.id` first, so a worker that is gone fails the call as `service worker for <id> is not active`; a worker that dies mid-call fails its unreported cases the moment Chrome reports the crash.

### How a payload reaches the worker and the page

- MV3 service workers and extension pages forbid `eval` and `new Function`, so a case body can never be rebuilt from a string inside the worker.
- Each call travels as ONE payload, built in Node: devkit's `appPayload` text (the in-app engine and `steps`) with `fn`'s source spliced in as a literal function.
- The payload is evaluated once, by CDP `Runtime.evaluate` (exempt from the page CSP) on the worker's session or the page's own, through devkit's `evaluateHeld` ([devkit/index.md](../devkit/index.md#test-modules-srctest)).
- Each case reports as one console line, the kit's event line, which the drive hands back to the kit.

### Testing your own views

```js
// test/boot/popup.test.js
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/extension/test');

describe('the popup', () => {
  inApp('boot', { view: 'popup' }, ({ test, waitFor }) => {
    test('the sign-in block shows', async () => {
      return waitFor(() => !document.getElementById('popup-signed-out').hidden);
    }, (value) => assert.strictEqual(value, true));
  });
});
```

- `inApp('boot', { view: '<name>' }, fn)` runs in YOUR built `views/<name>/index.html` ([#959](https://github.com/omegajs-dev/omega/issues/959)), the same pair a desktop built-view call takes, and lives under `test/boot/`. `inApp('view', ...)` always means a harness page, and `test/view/` holds those harness-page suites only.
- It loads your packaged extension (`packaged/chrome/raw/`, [test-boot-layer.md](test-boot-layer.md)): the page is your real built view with its real bundle, talking to your real background, and `page` is its `window`. Build first (`npm run build`); without a build every case reports skipped.
- The page opens at `domcontentloaded` and the cases start at once, so a case waits for its own UI to settle (`waitFor` on the DOM) before it reads.
- A view the project never built (no `views/<name>/index.html` in the loaded extension) fails the call, naming the missing file.
- The worked example is the playground extension target's [`test/boot/`](../../brands/playground-omega/targets/extension/test/boot) `popup.test.js` and `sidepanel.test.js`.

## Boot cases in Node: `extension()`

```js
// test/boot/extension-loads.test.js
const assert = require('node:assert/strict');
const { describe, test, extension } = require('@omega.js/extension/test');

describe('the extension boots end to end', () => {
  test('it has an ID and an MV3 manifest', async () => {
    const { id, manifest } = await extension();
    assert.match(id, /^[a-z]{32}$/);
    assert.strictEqual(manifest.manifest_version, 3);
  });
});
```

- `await extension()` opens Chrome with the packaged extension loaded at its first call in the file's process, and answers `{ id, manifest, popupUrl, optionsUrl, worker, page }`. Chrome closes at the file's end, pass or fail ([test-boot-layer.md](test-boot-layer.md#the-boot-helpers)).
- `await page()` opens a Puppeteer page; `callPage(tab, fn, ...args)` from the door runs `fn` in it and answers its value, the page holding its promise until the value has arrived (never a bare `page.evaluate` for a promise, [devkit/index.md](../devkit/index.md#test-modules-srctest)).
- The newest page handed out stays in front of any tab the extension opens itself (the install page a build not made for testing opens), so its waits fire.
- `await worker()` attaches the live service worker and answers a CDP session; the door's `evaluateInWorker(session, id, expression)` reads one value through it, awaiting a promise-valued expression.
- Each page and worker session closes when the case that opened it ends (one a `before` opened, when the first case ends).
- On a run with no built extension, `extension()` throws, and the door's `test`, `it`, `before` and `beforeEach` turn that into a skip naming `npm run build`, for that case and every later one in the file.

## Consumer pattern: use the build module

- Don't `require('json5')` or other transitive @omega.js/extension deps from consumer tests: they're not in your `package.json`. Use the build module, the same logic the framework uses:

```js
const build = require('@omega.js/extension/build');

const config   = build.getConfig();
const manifest = build.getManifest();
```

## Output

- The kit's runner prints each file's block whole (`▶ <file> (0.2s)`, a line per case, `✓`, `✗` or a skip with its reason), a failed case's message and diff under its line, then one totals line.
- The whole run is teed (ANSI-stripped) to `<targetRoot>/logs/test.log`, truncated fresh on each run: grep it after a run instead of scrolling.

## Why a custom harness instead of Jest or Vitest?

- Browser-context code (the background worker, the popup DOM, a content script) only runs inside Chromium. A faked `chrome.runtime` or a stubbed API passes tests while shipping broken extensions.
- Puppeteer gives a real Chromium with real `chrome.*` APIs, so the harness is the real thing, not a substitute you assert against. The cases still run on the kit's runner; only where they run is the framework's.
- Same trade-off @omega.js/desktop makes with Electron.

## See also

- [test-boot-layer.md](test-boot-layer.md): the boot layer, the packaged extension it loads
- [environment-detection.md](environment-detection.md): `omega.isTesting()` and friends
- [docs/shared/testing.md](../shared/testing.md): the layered mantra, the flag set, the brand-root fan-out
