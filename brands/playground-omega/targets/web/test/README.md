<!-- ========== Default Values ========== -->
# Project tests

Drop your project test suites here. `npx omega test` runs a production build, then the kit's test runner (`workkit test`) over this target: every `*.test.js` file runs in its own process, several at once, and the run ends on one totals line. `logs/test.log` holds the build and the whole run.

`test/smoke.test.js` is the framework's smoke cases, one call to `smokeCases()`: every page rendered, a themed 404, the main bundle on disk, every internal link and picture resolving, every page auditing clean. Keep it.

## Where a suite goes

The directory is a convention: every suite runs in Node, so keep each file in the directory that names what it tests.

| Directory | Runtime | Use for |
|---|---|---|
| `test/build/` | Plain Node | Config resolution and the built site in `dist/`: a page renders, carries the right content, links where it should |
| `test/pages/` | Node, with a real Chrome page per case | Page modules (`src/assets/js/pages/`): each runs in a page of its own through `casePage` from `@omega.js/web/test`, its requests answered by the case, and the case checks in Node |
| `<brandRoot>/test/e2e/` | A real browser against the real local stack | End-to-end: the brand's own browser lane, which `npx omega test` at the brand root runs before every target |

`npx omega test` builds `dist/` before the suites run, so a suite reads it directly; run `npx omega build` first when calling `node <file>` on one suite. `test/_init.js`, an ES module whose default export is a factory (`export default ({ projectRoot }) => ({ setup })`), runs its `setup()` once before the runner starts, for a fixture a suite needs.

That build never calls a translation provider, `--extended` or not: it reads only the saved translations in `translations/`, and a page with none ships untranslated.

## The flags

Each is optional, and a value follows its flag after `=`. A flag no target takes is refused by name, and nothing runs.

| Flag | What it does |
|---|---|
| `[paths]` | Runs only these suite files, folders or quoted globs, each read from the folder you type it in: `npx omega test test/build/config.test.js` builds, then runs that file alone, no smoke case |
| `--scope=brand` | This target's own `test/`: the default when you type no path |
| `--scope=framework` | @omega.js/web's own suites, against this target |
| `--scope=all` | Both: yours, then the framework's |
| `--filter=<text>` | Only the cases whose name holds the text |
| `--pool=<n>` | How many suite files run at once: one fewer than the machine's cores when left off |
| `--extended` | Sets `TEST_EXTENDED_MODE=true` for the run: a case gated on it calls REAL external services instead of skipping ([below](#coverage)) |
| `--target=<names>` | At the brand root only: the targets to run, a comma list of names |

Web has no `--lane`.

## Coverage

Every feature ships with tests at every layer it has a surface in: config and built output (`build`), page logic (`pages`), end-to-end in a real browser (the brand e2e lane). Skip a layer only when the feature genuinely has no surface there; "the logic test covers it" does not excuse the built-output test.

- **Content gets no test, written or run**: posts, team members, pictures, saved translations, every path the brand root's `.gitattributes` marks `linguist-documentation`. What omega makes from them, such as the blog, category and tag pages, gets none here either: omega tests it. Test what omega cannot know, such as a toy of your own theme.

A normal run never calls a real external service (Firebase, analytics, any network call): the case gives its answer, or skips. `--extended` calls the real one (Allowed stand-ins, under [See also](#see-also)). Gate the cases that call the real one on `process.env.TEST_EXTENDED_MODE` (`if (process.env.TEST_EXTENDED_MODE !== 'true') return t.skip('extended mode off');`) and run them with `npx omega test --extended` (or `TEST_EXTENDED_MODE=true`). `TEST_EXTENDED_MODE` is the shared, unprefixed name across every OMEGA framework (@omega.js/backend, @omega.js/extension, @omega.js/web, @omega.js/desktop).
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

The door also hands a case Node's hooks (`before`, `after`) and the kit's helpers (`mkTmp`, `ownEnv`, ...); a case cleans up through `t.after(fn)` and waits through `t.waitFor`. `ownEnv(vars)` is a copy of `process.env` with `vars` applied, to hand to code that takes an `env`.

Name every file `<concern>.test.js`: the suffix is how the runner finds it, so a helper or fixture under `test/` that does not end in `.test.js`, or sits under a `_`-prefixed name, never runs. A suite that must run alone, one that holds a fixed port or folder, is named `<concern>.serial.test.js`.

## See also

`node_modules/@omega.js/manager/docs/web/test-framework.md`: full reference for the web test run (the smoke cases, the exception file, the flags).

`node_modules/@omega.js/manager/docs/shared/testing.md`: how a page case is written (A page case), and what a test may replace (Allowed stand-ins).

<!-- ========== Custom Values ========== -->
## This project's suites

- `build/config.test.js`: the config resolves the playground as the web target, and the home page renders through its theme.
- `build/download.test.js`: /download carries the brand name and a link to every desktop installer.
- `build/notes.test.js`: /notes as the production build ships it.
- `pages/notes.test.js`: the /notes page module draws what GET /notes answers.
- The browser proof is the brand lane, `test/e2e/auth-return.serial.test.js` at the brand root.
