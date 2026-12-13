# Testing

@omega.js/client's suites run on the kit's runner (`workkit test`), one process per file. There is no browser and no jsdom: a hand-rolled setup file stands in for the browser globals the modules touch, and every suite drives the real modules from `src/` (or the built `dist/` where it pins the shipped output). The suite shape (`describe`, `test`, `before` and `after` from the door `@omega.js/devkit/test`, checks through `node:assert/strict` taken from Node) and the pipeline the package sits in are in [docs/shared/testing.md](../shared/testing.md).

## Running tests

```bash
npm test                              # prepare, then every suite under test/
npm test -- test/runtime/*            # one folder
npm test -- test/runtime/storage.test.js   # one file
npm test -- --filter=<text>           # only the cases whose name holds the text
node test/runtime/storage.test.js     # one file, run on its own
```

`npm test` is `npm run prepare && workkit test`: the build first (some suites read `dist/`), then the kit's runner over `test/`, each `*.test.js` file in its own process, so a suite's module-scope state never reaches the next file. The run prints to the terminal and writes no log file. A file run on its own with `node` runs its cases right there, since they are Node's own `describe` and `test`.

## The layout

| File | What it is |
|---|---|
| `test/**/*.test.js` | The suites, in folders named for what they test ([the rule](../shared/testing.md#mirrored-suite-shape)): each registers its cases in one `describe` block, asserting through `node:assert/strict` |
| `test/lib/setup.js` | The browser globals, set on load: every suite that touches them requires it right after the door (`require('../lib/setup.js')`), and `test/lib/helpers.js` requires it too. They are plain objects (`window` with `location`, `screen`, `matchMedia` and in-memory `localStorage`/`sessionStorage`; a minimal `document`; `navigator` with `clipboard` and an inert `serviceWorker`; `URL`, `URLSearchParams`, `self`). A window `addEventListener` call is recorded in `global.__omegaListeners.window`. It exports `makeDocument()`, a fresh document keeping its own `listeners`: a case that changes the page builds one and hands it in (`new Omega(doc)`, `createFeedPoller({ doc })`) |
| `test/lib/helpers.js` | The shared harness (below). It requires `setup.js` itself, so a suite that loads it has the globals |

## The shared Omega instance

`test/lib/helpers.js` exports `TEST_CONFIG` (a config with `environment: 'testing'`, Firebase and Sentry off), `setPathPrefix(prefix)` (stamps the base path on `<html>` and returns the undo), and the four functions behind the one instance a suite shares:

- `createOmega(doc?)`: imports `src/index.js` and builds a fresh `Omega` on `doc` (the global document when none is given; a suite that changes the page hands in its own `makeDocument()`).
- `getOmega()`: returns that instance.
- `clearStorage()`: empties `localStorage` and `sessionStorage`.
- `disposeOmega()`: clears the version-check interval `initialize()` arms, which would otherwise hold the process open.

Every suite that requires the helper wires all three hooks the same way:

```js
const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/devkit/test');
require('../lib/setup.js');
const { getOmega, TEST_CONFIG, createOmega, clearStorage, disposeOmega } = require('../lib/helpers.js');

const beforeEachHook = clearStorage;

describe('storage', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  test('Storage Module > should set and get values', async () => {
    await beforeEachHook();
    // ...
  });
});
```

`before` builds the instance once before the first case, `after` disposes it after the last, and each case opens by clearing storage. A suite that calls `getOmega().initialize(TEST_CONFIG)` does it in its own run-once hook at the top of the cases that need it.

## See also

- [docs/devkit/index.md](../devkit/index.md) § Test modules: the door `@omega.js/devkit/test`
- [docs/shared/testing.md](../shared/testing.md): the tiered pipeline and the two runners
