# Test Framework: Boot Layer

- The `boot` layer launches headless Chromium with the **consumer's actual built extension** loaded unpacked, then checks it from Node through `extension()`, or from inside one of its built views through `inApp('boot', { view }, fn)`.
- It replaces shell-level "did the extension load?" smoke tests with deterministic pass/fail.

## What boot tests verify

- Things that ONLY break when the whole pipeline assembles correctly:
  - the packaged manifest is valid strict JSON (no JSON5 leakage);
  - every referenced file (`background.service_worker`, content scripts, popup HTML) exists on disk;
  - the service worker boots without errors, and `chrome.runtime.id` is assigned;
  - the popup page loads at `chrome-extension://<id>/<popup_path>`;
  - messages between a page and the background round-trip.
- If a boot test passes, the extension at minimum *loads* in a real Chrome, which catches a class of bugs unit tests can't (missing assets, manifest schema drift, file path typos).

## Test file shape

```js
// test/boot/extension-boots.test.js
const assert = require('node:assert/strict');
const { describe, test, extension, callPage } = require('@omega.js/extension/test');

describe('extension boots end to end', () => {
  test('extension has a valid ID and an MV3 manifest', async () => {
    const { id, manifest } = await extension();
    assert.match(id, /^[a-z]{32}$/);
    assert.strictEqual(manifest.manifest_version, 3);
  });

  test('the popup renders', async () => {
    const { popupUrl, page } = await extension();
    const tab = await page();
    await tab.goto(popupUrl, { waitUntil: 'domcontentloaded' });
    assert.ok(await callPage(tab, () => Boolean(document.body)));
  });
});
```

- A boot case with no view runs in Node, so its body may `require` what it needs and close over its file.

## The boot helpers

| Name | Type | Description |
|---|---|---|
| `extension()` | async function | Opens Chrome with the built extension at its first call in the file's process, and answers the fields below. Chrome closes at the file's end, pass or fail. |
| `id` | string | The extension's `chrome-extension://<id>` ID: random per launch, 32 chars a-z |
| `manifest` | object | The parsed `manifest.json` |
| `popupUrl` | string\|null | `chrome-extension://<id>/<manifest.action.default_popup>`, or null |
| `optionsUrl` | string\|null | `chrome-extension://<id>/<manifest.options_ui.page>`, or null |
| `page()` | async function | Opens a Puppeteer page, closed when the running case ends (one a `before` opened, when the first case ends). The newest page handed out stays in front of any tab the extension opens itself. |
| `worker()` | async function | Attaches the LIVE service worker and answers a CDP session, detached when the case ends; the door's `evaluateInWorker(session, id, expression)` reads one value through it, awaiting a promise |
| `callPage(tab, fn, ...args)` | function, from the door | Runs `fn` in `tab` with its arguments and answers its value, the page holding its promise until the value has arrived ([test-framework.md](test-framework.md#boot-cases-in-node-extension)) |

- One Chrome serves every case of a file; each page and worker session is the running case's own.
- **Timeouts.** A Node case gets the kit's `CASE_TIMEOUT` unless its `timeout` option says otherwise. The FIRST run after a fresh build initializes the extension's Firebase service worker cold (observed 20-30s, [#262](https://github.com/omegajs-dev/omega/issues/262)), so a wait on it sizes its own `timeout`.

## Cases that run inside a built view

- `inApp('boot', { view: '<name>' }, fn)`, kept under `test/boot/` with the rest of the boot suites (`test/view/` holds harness-page suites only), runs inside `chrome-extension://<id>/views/<name>/index.html` of the loaded extension, in a fresh page of its own Chrome.
- `fn` travels into the page as text, as on every in-app layer, and is handed `page`, the view's `window` ([test-framework.md](test-framework.md#testing-your-own-views)).
- A view the build does not carry (no `views/<name>/index.html` in the loaded directory) fails the call, naming the file.

## Extension-directory discovery

- `omega test` finds the consumer's Chrome-loadable build once per run and writes it to the run's facts as their `boot` entry (`const { boot } = bootFacts(root, { env })`: `{ projectRoot, dir, manifestPath }`, or `{ skip }`, or `{ error }`, each with `args`). It looks in this order:
  1. `OMEGA_TEST_BOOT_DIR` (absolute path): a full override;
  2. `<consumer>/packaged/chrome/raw/`: the default, what @omega.js/extension's gulp pipeline produces and what "Load unpacked" takes;
  3. `<consumer>/dist/`: for non-standard pipelines (and the framework's own fixture extension, authored as strict JSON).
- **A directory qualifies only when its `manifest.json` is STRICT JSON**, what Chrome can parse. The intermediate `<consumer>/dist/` (JSON5) exists after any dev run or `omega clean`, so it is passed over and named in the skip ([#575](https://github.com/omegajs-dev/omega/issues/575)).
- An explicitly named `OMEGA_TEST_BOOT_DIR` is a decision, not a fallback, so a manifest Chrome can't parse THERE fails every boot case with the reason:

```
<dir>/manifest.json is not strict JSON (Chrome refuses comments, trailing commas and single quotes: <parser error>). OMEGA_TEST_BOOT_DIR names this directory: point it at a packaged/<browser>/raw/ output, or unset it and run `npm run build`.
```

- How the Chrome starts, and how long it gets, is devkit's `launchBrowser` ([devkit/index.md](../devkit/index.md#test-modules-srctest)). The facts' `boot` entry carries `args`, the Chrome switches this launch adds.
  - On a normal run they are `OFFLINE_ARGS`: one `--host-resolver-rules` switch that refuses every host but `127.0.0.1` and `localhost`. So the Chrome reaches no live site whatever the build points at, a production build's install page included, and a local server the case starts still answers.
  - `OFFLINE_ARGS` and `chromeArgs(env)`, which picks them, are devkit's (`@omega.js/devkit/test/offline-args`), the switch every desktop run's Electron takes too.
  - Under `--extended` (`TEST_EXTENDED_MODE`) they are empty: that mode is for real services.
  - The harness extension's Chrome, the `background` and `view` layers', gets the same switches: the facts' `harness` entry is `{ dir, args }`, its `args` from the same `chromeArgs(env)`.
  - A caller that writes its own facts, such as an end-to-end lane, sets its own.
- Most consumers don't need to think about this: `npm run build && npx omega test` works.

## OMEGA_TEST_BOOT_PROJECT vs OMEGA_TEST_BOOT_DIR

| Env | Purpose |
|---|---|
| `OMEGA_TEST_BOOT_PROJECT` | Root of a different project to load instead of the run's own. Set when @omega.js/extension tests itself (the bundled fixture under `src/test/fixtures/consumer-extension`). |
| `OMEGA_TEST_BOOT_DIR` | Absolute path of the directory holding `manifest.json`: short-circuits the discovery order. For monorepo layouts or custom output dirs. |

## What happens when the extension can't load

- An extension Chrome refuses, such as one with a malformed manifest or a missing file, fails at the launch with Chrome's own reason: `Chrome did not load the extension at <dir>: <Chrome's reason>`.
- An extension Chrome accepts can still show no `chrome-extension://` target. That fails too, naming the two causes: its manifest names no `background.service_worker` and it opened no page, or its worker was slow to start.

## Skipping before a build

- A build that `npm start` left there says development. The run then loads a copy of it that says testing, in `<consumer>/.omega/test-app/`, so no page shows the DEV tab. A build named by `OMEGA_TEST_BOOT_DIR` is loaded as it is.
- Boot tests assume `packaged/chrome/raw/` exists; they don't trigger `npm run build` themselves. With no candidate carrying a strict-JSON manifest, every boot case reports skipped with the reason:

```
no built extension: no strict-JSON manifest.json in /path/to/project/packaged/chrome/raw, /path/to/project/dist; /path/to/project/dist/manifest.json is not strict JSON (the JSON5 source Chrome refuses); run `npm run build` first
```

- In CI, run build then test in separate steps so failures are isolated.

## The package's own run (the bundled fixture)

- In @omega.js/extension's own run, the boot layer loads a hand-authored fixture extension (`src/test/fixtures/consumer-extension/`), a known-good minimal MV3 extension.
- A target's `npx omega test --scope=framework` runs the same boot suites against the target's own packaged extension: each case that asserts what only the fixture holds skips there through `fixtureOnly()`, and the rest run ([test-framework.md](test-framework.md#where-suites-live)).

## Why this exists

- Build-layer tests verify "the manifest source is well-formed", and background-layer tests verify "@omega.js/extension's framework code works inside a worker". Neither catches "the consumer's actual pipeline assembles into a Chrome-loadable extension". Boot tests do.

## See also

- [test-framework.md](test-framework.md): the layers, `inApp`, the flag set
- [environment-detection.md](environment-detection.md): `omega.isTesting()` and friends
