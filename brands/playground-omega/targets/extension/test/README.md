<!-- ========== Default Values ========== -->
# Project tests

Drop your project test suites here. `npx omega test` runs the kit's test runner (`workkit test`) over this target, one suite file at a time, since every Chrome file holds a browser; the run ends on one totals line. `logs/test.log` holds the whole run.

## Where a suite goes

The directory is a convention: what a file runs in is decided by the call it makes, so keep each file in the directory that names it.

| Directory | Runtime | Use for |
|---|---|---|
| `test/build/` | Plain Node | Build-time logic, manifest validation, pure utilities |
| `test/background/` | `inApp('background', fn)`: the framework's harness extension, MV3 service worker | Background messaging, auth source-of-truth, alarms |
| `test/view/` | `inApp('view', { context }, fn)`: a page of the harness extension (`context` is `'popup'`, the default, `'options'` or `'sidepanel'`) | The `omega` surface and @omega.js/client in a bare page, never your own UI |
| `test/boot/` | YOUR packaged extension: `inApp('boot', { view: '<name>' }, fn)` inside `views/<name>/index.html`, or Node through `extension()` | End-to-end smoke tests (does the extension load, does the background register), and your own views: real events on the real DOM, `data-omega-bind` directives |

The boot layer loads your build from `packaged/`, so run `npm run build` first: on a target with no build every boot case reports skipped, naming the command. `test/_init.js`, an ES module whose default export is a factory (`export default ({ projectRoot }) => ({ setup })`), runs its `setup()` once before the runner starts, for a fixture a suite needs.

## The flags

Each is optional, and a value follows its flag after `=`. A flag no target takes is refused by name, and nothing runs.

| Flag | What it does |
|---|---|
| `[paths]` | Runs only these suite files, folders or quoted globs, each read from the folder you type it in: `npx omega test test/build/manifest.test.js` runs that file alone, `npx omega test test/boot` that folder |
| `--scope=brand` | This target's own `test/`: the default when you type no path |
| `--scope=framework` | @omega.js/extension's own suites, against this target |
| `--scope=all` | Both: yours, then the framework's |
| `--filter=<text>` | Only the cases whose name holds the text |
| `--pool=1` | The only width extension takes, and the default: each Chrome file holds a browser |
| `--extended` | Sets `TEST_EXTENDED_MODE=true` for the run: a case gated on it calls REAL external services instead of skipping ([below](#coverage)) |
| `--target=<names>` | At the brand root only: the targets to run, a comma list of names |

Extension has no `--lane`.

## Cases that run inside Chrome

An `inApp` file's cases run inside Chrome. `fn` is sent into the worker or page as text, so a case reaches only what it is handed and the context's globals (`chrome.*`, `document`): `{ test, before, after, steps, waitFor, thrownBy }`, plus `page` (the window) on `view` and `boot`. A case is `test(name, run, check)`: `run` runs in Chrome and returns plain JSON (facts, never a verdict), and `check(value)` runs in Node with `node:assert/strict`. A case with nothing to check takes two arguments. Inside Chrome, `waitFor(condition, { timeout })` polls until the condition returns a truthy value, and `thrownBy(fn)` answers the message `fn` throws (null when it returns), for a case to return where Node would call `assert.throws`.

A boot suite with no view runs in Node: `const { id, manifest, popupUrl, optionsUrl, worker, page } = await extension();` opens Chrome with your packaged extension once per file and closes it at the file's end. `await page()` opens a Puppeteer page and `callPage(tab, fn, ...args)` runs a function inside one; each page closes when its case ends.

## Coverage

Every feature ships with tests at every layer it has a surface in: logic (`build`/`background`), UI (`view`), end-to-end (`boot`). Skip a layer only when the feature genuinely has no surface there; "the logic test covers it" does not excuse the UI test.

- **Content gets no test, written or run**: posts, team members, pictures, saved translations, every path the brand root's `.gitattributes` marks `linguist-documentation`. What omega makes from them, such as the blog, category and tag pages, gets none here either: omega tests it. Test what omega cannot know, such as a toy of your own theme.

A normal run never calls a real external service (Firebase, push, network): the case gives its answer, or skips. `--extended` calls the real one (Allowed stand-ins, under [See also](#see-also)). Gate the cases that call the real one on `process.env.TEST_EXTENDED_MODE` (`if (process.env.TEST_EXTENDED_MODE !== 'true') return t.skip('extended mode off');`) and run them with `npx omega test --extended` (or `TEST_EXTENDED_MODE=true`). `TEST_EXTENDED_MODE` is the shared, unprefixed name across every OMEGA framework (@omega.js/backend, @omega.js/extension, @omega.js/web, @omega.js/desktop).
## Quick example

A suite registers its cases with `describe` and `test` from the framework's test door, `@omega.js/extension/test`, and checks with Node's own `node:assert/strict`:

```js
// test/build/config.test.js
const assert = require('node:assert/strict');
const build = require('@omega.js/extension/build');
const { describe, test } = require('@omega.js/extension/test');

describe('config', () => {
  test('the project config carries a brand id', () => {
    assert.ok(build.getConfig().brand.id);
  });
});
```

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

The door also hands a Node case the kit's helpers (`mkTmp`, `ownEnv`, ...); a Node case cleans up through `t.after(fn)`, waits through `t.waitFor` and skips through `t.skip(reason)`. `ownEnv(vars)` is a copy of `process.env` with `vars` applied, to hand to code that takes an `env`.

Name every file `<concern>.test.js`: the suffix is how the runner finds it, so a helper or fixture under `test/` that does not end in `.test.js`, or sits under a `_`-prefixed name, never runs.

## See also

`node_modules/@omega.js/manager/docs/extension/test-framework.md`: full reference for the extension test run (the layers, the harness, the boot layer, the flags).

`node_modules/@omega.js/manager/docs/shared/testing.md`: what a test may replace (Allowed stand-ins).

<!-- ========== Custom Values ========== -->
## This project's suites

- `boot/notes-background.test.js`: background's notes commands in the packaged worker, signed in and out, its API answered by the suite.
- `boot/notes-count.test.js`: the packaged background answers `notes:count` asked from the popup.
- `boot/notes-manifest.test.js`: the packaged manifest's notes permissions, and its content script match compiled to the `brand.url` origin.
- `boot/options-content.test.js`: the options switch saves the setting, and the content script on the brand site (served by request interception) sends a selection to background.
- `boot/popup.test.js`: the popup's signed-out state and its "Open notes" button.
- `boot/sidepanel.test.js`: a real submit in the side panel reaches background and shows its answer.

A restarted worker answering a signed-in `notes:count` from its own restored session is proven against the real emulator by the monorepo's root extension auth file (`test/e2e/extension-auth.serial.test.js`, in root `npm test`), not by a suite here.
