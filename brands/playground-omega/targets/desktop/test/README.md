<!-- ========== Default Values ========== -->
# Project tests

Drop your project test suites here. `npx omega test` runs the kit's test runner (`workkit test`) over this target, one suite file at a time, since every in-app file holds the app; the run ends on one totals line. `logs/test.log` holds the whole run.

## Where a suite goes

The directory is a convention: what a file runs in is decided by the call it makes, so keep each file in the directory that names it.

| Directory | Runtime | Use for |
|---|---|---|
| `test/build/` | Plain Node | Build-time logic, config validation, pure utilities |
| `test/main/` | `inApp('main', fn)`: the framework's harness app, main process | IPC, storage, windows, anything that needs `app.*` |
| `test/renderer/` | `inApp('renderer', fn)`: a hidden window on the framework's harness page | Renderer-side logic, DOM, preload bridge |
| `test/boot/` | `inApp('boot', fn)`: YOUR built app, main process; `inApp('boot', { view: '<name>' }, fn)`: that view of it | End-to-end smoke tests (does the app boot, does main show a window, do IPC handlers register), and your own views |

`npx omega test` builds the app into `.omega/test-app/` (never your `dist/`) when the run selects a `test/boot/` suite. `test/_init.js`, an ES module whose default export is a factory (`export default ({ projectRoot }) => ({ setup })`), runs its `setup()` once before the runner starts, for a fixture a suite needs.

A path narrows the run, from the target root: `npx omega test test/build/config.test.js` runs that file alone, `npx omega test test/boot` that folder. `--filter=<text>` runs only the cases whose name holds the text. `--scope=framework` runs @omega.js/desktop's own suites against this target, `--scope=all` yours, then the framework's.

## Cases that run inside the app

An `inApp` file's cases run inside Electron. `fn` is handed `{ test, before, after, steps, waitFor, thrownBy }` plus the layer's helpers: `main` hands `omega` (the harness instance), `renderer` hands `page` (the window), `boot` hands `omega` (YOUR booted instance), `projectRoot`, `appRoot`, `frameworkDistRoot`, `distSnapshotBefore` and `require`, and `boot` with a view hands `page`.

A case is `test(name, run, check)`: `run` runs in the app and returns plain JSON (facts, never a verdict), and `check(value)` runs in Node with `node:assert/strict`. A case with nothing to check takes two arguments. A `main` file loads whole inside the app, so code outside `fn` is reachable there; every other layer sends `fn` into the app as text, so a case reaches only what it is handed and the app's globals. Inside the app, `waitFor(condition, { timeout })` polls until the condition returns a truthy value, and `thrownBy(fn)` answers the message `fn` throws (null when it returns), for a case to return where Node would call `assert.throws`.

A flow that launches the app twice from Node uses `secondLaunch({ afterLine, env })` from the same door, in a Node `before`; it answers the launches' exits.

## Coverage

Every feature ships with tests at every layer it has a surface in: logic (`build`/`main`), UI (`renderer`), end-to-end (`boot`). Skip a layer only when the feature genuinely has no surface there; "the logic test covers it" does not excuse the UI test.

Tests that hit REAL external services (Firebase, analytics, update feeds) are skipped by default. Gate them on `process.env.TEST_EXTENDED_MODE` (`if (process.env.TEST_EXTENDED_MODE !== 'true') return t.skip('extended mode off');`) and run them with `npx omega test --extended` (or `TEST_EXTENDED_MODE=true`). `TEST_EXTENDED_MODE` is the shared, unprefixed name across every OMEGA framework (@omega.js/backend, @omega.js/extension, @omega.js/web, @omega.js/desktop). Never mock the external service: skip it in-source.

## Quick example

A suite registers its cases with `describe` and `test` from the framework's test door, `@omega.js/desktop/test`, and checks with Node's own `node:assert/strict`:

```js
// test/build/config.test.js
const assert = require('node:assert/strict');
const build = require('@omega.js/desktop/build');
const { describe, test } = require('@omega.js/desktop/test');

describe('config', () => {
  test('the project config carries a brand id', () => {
    assert.ok(build.getConfig().brand.id);
  });
});
```

```js
// test/main/storage.test.js
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('storage', () => {
  inApp('main', ({ test, omega }) => {
    test('a stored value reads back', () => {
      omega.storage.set('greeting', 'hello');
      return omega.storage.get('greeting');
    }, (value) => assert.strictEqual(value, 'hello'));
  });
});
```

The door also hands a Node case the kit's helpers (`mkTmp`, `withEnv`, ...); a Node case cleans up through `t.after(fn)`, waits through `t.waitFor` and skips through `t.skip(reason)`.

Name every file `<concern>.test.js`: the suffix is how the runner finds it, so a helper or fixture under `test/` that does not end in `.test.js`, or sits under a `_`-prefixed name, never runs.

## See also

`node_modules/@omega.js/manager/docs/desktop/test-framework.md`: full reference for the desktop test run (the layers, the harness, the boot build, the flags).

<!-- ========== Custom Values ========== -->
## This project's suites

- `main/notes-ipc.test.js`: main's half of the notes feature (`src/lib/notes.js`) on the harness's real IPC, app store and auth.
- `boot/notes.test.js`: the notes channels, tray item, menu item, context-menu item, deep link and settings window in the real bundle.
- `boot/notes-view.test.js` (`view: 'main'`): the main view's notes panel, driven by real submits and app-store writes.

The real suites beside this file are the worked example: [`build/config.test.js`](build/config.test.js) asserts the identity this project's `config/omega.json5` resolves to, [`boot/app-boots.test.js`](boot/app-boots.test.js) boots the real built bundle and asserts what `src/main.js` and `src/integrations/` wire up, and [`boot/main-view.test.js`](boot/main-view.test.js) (`view: 'main'`) asserts what `src/views/main/` puts on screen.
