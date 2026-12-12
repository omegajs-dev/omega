<!-- ========== Default Values ========== -->
# Project tests

Drop your project test suites here. `npx omega test` runs a production build, then the kit's test runner (`workkit test`) over this target: every `*.test.js` file runs in its own process, several at once, and the run ends on one totals line. `logs/test.log` holds the build and the whole run.

`test/smoke.test.js` is the framework's smoke cases, one call to `smokeCases()`: every page rendered, a themed 404, the main bundle on disk, every internal link resolving, every page auditing clean. Keep it.

## Where a suite goes

The directory is a convention: every suite is plain Node, so keep each file in the directory that names what it tests.

| Directory | Runtime | Use for |
|---|---|---|
| `test/build/` | Plain Node | Config resolution and the built site in `dist/`: a page renders, carries the right content, links where it should |
| `test/pages/` | Plain Node | Page modules (`src/assets/js/pages/`): one that imports framework code loads through `loadModule` from `@omega.js/web/test`, with the browser objects it touches passed in |
| `<brandRoot>/test/e2e/` | A real browser against the real local stack | End-to-end: the brand's own browser lane, which `npx omega test` at the brand root runs before every target |

`npx omega test` builds `dist/` before the suites run, so a suite reads it directly; run `npx omega build` first when calling `node <file>` on one suite. `test/_init.js`, an ES module whose default export is a factory (`export default ({ projectRoot }) => ({ setup })`), runs its `setup()` once before the runner starts, for a fixture a suite needs.

A path narrows the run, from the target root: `npx omega test test/build/config.test.js` builds, then runs that file alone, no smoke case; a folder runs every suite under it. `--filter=<text>` runs only the cases whose name holds the text.

## Coverage

Every feature ships with tests at every layer it has a surface in: config and built output (`build`), page logic (`pages`), end-to-end in a real browser (the brand e2e lane). Skip a layer only when the feature genuinely has no surface there; "the logic test covers it" does not excuse the built-output test.

## Quick example

A suite registers its cases with `describe` and `test` from the framework's test door, `@omega.js/web/test`, and checks with Node's own `node:assert/strict`:

```js
// test/build/config.test.js
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test } = require('@omega.js/web/test');
const { loadSiteData } = require('@omega.js/web/consumer');

describe('config', () => {
  test('the project config carries a brand id', () => {
    const site = loadSiteData(path.join(__dirname, '..', '..'));

    assert.ok(site.brand.id);
  });
});
```

The door also hands a case Node's hooks (`before`, `after`) and the kit's helpers; a case cleans up through `t.after(fn)` and waits through `t.waitFor`.

Name every file `<concern>.test.js`: the suffix is how the runner finds it, so a helper or fixture under `test/` that does not end in `.test.js`, or sits under a `_`-prefixed name, never runs. A suite that must run alone, one that holds a fixed port or folder, is named `<concern>.serial.test.js`.

## See also

`node_modules/@omega.js/manager/docs/web/test-framework.md`: full reference for the web test run (the smoke cases, the exception file, the flags).

<!-- ========== Custom Values ========== -->
## This project's suites

- `build/config.test.js`: the config resolves the playground as the web target, and the home page renders through its theme.
- `build/download.test.js`: /download carries the brand name and a link to every desktop installer.
- `build/notes.test.js`: /notes as the production build ships it.
- `pages/notes.test.js`: the /notes page module draws what GET /notes answers.
- The browser proof is the brand lane, `test/e2e/auth-return.serial.test.js` at the brand root.
