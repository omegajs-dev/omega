# Test Framework

`npx omega test` in an @omega.js/web app is **a production build, then the kit's test runner** (`workkit test`, from the installed `workkit-core`) in the target: the five smoke cases over the build and your own suites, each file in its own process, ending on one totals line. `--scope=framework` runs web's own shipped suites against the target instead, `--scope=all` both.

- Every web suite registers its cases with `describe` and `test` from the test door, `@omega.js/web/test`, and checks with Node's own `node:assert/strict`: the kit's shape ([testing.md](../shared/testing.md)).
- The verb is [src/commands/test.js](../../packages/web/src/commands/test.js); it starts the runner through `@omega.js/devkit/test/run-kit` ([devkit/index.md](../devkit/index.md#test-modules-srctest)).

## 🚫 NEVER mock: test against a real build

Web's test surface is a real Eleventy build over real fixture content. **Do not hand-roll fake engines, fake config objects, or a stubbed `site` global**: build a fixture site and assert on the emitted HTML/CSS/JS, the way the framework's own suite does (`test/lib/build.js` is the shared build harness; fixtures live in `test/fixtures/`).

**A pure function is called directly.** A function with zero I/O (a merge helper, a path resolver, a frontmatter validator) can be `require`d and called directly with plain inputs. That is not mocking; there is nothing to mock. The moment the code under test touches the engine, the asset pipeline, or the filesystem, it runs for real.

What a test may replace is one list, shared by every framework: [Allowed stand-ins](../shared/testing.md#allowed-stand-ins). On web that is mostly a cloud's answer, which a page case gives on a route: Google's sign-in, a payment provider, a pixel's script, the translation provider.

## Test coverage: every surface gets a test (HARD RULE)

A feature is not done when it works. It is done when every surface it exposes is proven at the LOWEST layer that can prove it ([docs/shared/testing.md](../shared/testing.md), the ratified mantra):

| Coverage | Where | Proves |
|---|---|---|
| **Unit** | a suite calling the module directly | The function does the right thing with known inputs |
| **Integration** | a suite that runs a REAL build over a fixture site | The pieces wire together: the page renders, the asset lands, the manifest names it |
| **End-to-end** | the monorepo's corpus / cross-stack lanes | The contract survives across framework boundaries (brand to backend, real browser) |

**Skipping a layer is the exception, not the default.** A layer may be skipped ONLY when the feature genuinely has no surface there: a pure build-time utility has no rendered output; a CSS-token change has no logic to call. Convenience is never a reason. "The unit test already covers it" does NOT excuse the build test: unit tests prove the logic, build tests prove the wiring (a section can come unhooked while every unit test stays green). When in doubt, write the test.

- **Content gets no test, and neither does what omega makes from it**, such as the blog's pages: [what needs no test in a brand](../shared/testing.md#what-needs-no-test-in-a-brand).

## Running tests

```bash
npx omega test                               # production build, then every suite under the target: the smoke cases and your test/ suites
npx omega test test/build/notes.test.js      # build, then only that file
npx omega test test/build                    # build, then every suite under that folder
npx omega test "test/**/*.notes.test.js"     # build, then every suite file the quoted glob matches
npx omega test --filter=sitemap              # build, then only the cases whose name holds the text
npx omega test --scope=framework             # build, then @omega.js/web's own shipped suites against this target
npx omega test --scope=all                   # build, then your suites, then the framework's
```

- A path is a suite file, a folder or a quoted glob, read from the folder the command runs in ([testing.md](../shared/testing.md#the-flags)).
  - One of @omega.js/web's own suites is named by where it is, with no `--scope`: `npx omega test ../../node_modules/@omega.js/web/test/styles/orphan-properties.test.js`.
  - A path picking no suite stops the run before the build: `No test file matches "<path>".`, exit 1, so a typo costs a second rather than a whole build.
  - A `--filter` that matches no case fails after it with the kit's `No case matches <text>`, exit 1.
- `--scope=framework` starts the kit's runner in @omega.js/web's own package folder (the installed copy in a brand), with this target's root in `OMEGA_TEST_TARGET_ROOT` ([testing.md](../shared/testing.md#how-a-scope-runs)).
- A prefix word (`framework:`, `project:`, `brand:`, `full:`, `mgr:`, `omega:`, a framework id such as `web:`) is refused naming `--scope`, and nothing runs; so is a `--filter` with no text after `=`.
- `--extended` sets `TEST_EXTENDED_MODE=true` for the build, the hook and every suite, and prints the shared warning first.
- Under a brand-root run (`OMEGA_TEST_FANOUT=1`), a filter matching no case answers the no-match code 3 instead, so the brand counts a miss, not a failure ([testing.md § Brand root](../shared/testing.md#brand-root-cp94b)). The brand root checks the paths itself and hands this target only those that reach it.

### What a run does, in order

1. **It names `testing`** for the whole run: `OMEGA_ENVIRONMENT=testing`, so every suite, the project `_init.js` and every child process read `isTesting()` as true ([docs/shared/config.md](../shared/config.md)).
2. **It tees the run to `logs/test.log`** at the target root, truncated per run and ANSI-stripped: the build's lines and the runner's whole output, its totals line included. Grep it rather than re-running ([docs/shared/logging.md](../shared/logging.md)).
3. **`ensureTarget`** heals the target's framework-owned files, as every verb does, `test/smoke.test.js` among them when it is missing.
4. **The paths are checked before the build**, against each scope by the kit's own suite walk (`runScopes`, the one entry every framework's verb runs through): a path naming no suite prints `No test file matches "<path>".` and the run exits 1.
5. **The production build**, always, a path run too: the same code path as `npx omega build` (assets, Eleventy, PurgeCSS, `dist/`, plus translation when configured). The build names production for itself and puts back the environment it found when it ends, success or throw, so the suites still read `testing`.
6. **Each chosen scope's `test/_init.js` `setup()`**, awaited once (below).
7. **The kit's runner** over each chosen scope, `workkit test [paths] [--filter=<text>]`: in the target root for `brand`, in the web package for `framework`, brand first. Each prints every suite file it picks, then one totals line. Its output passes through the verb, so `logs/test.log` holds it.

The verb exits with the runner's code: 0 on a green run, non-zero on a failed case or a run error. A build or `_init.js` failure exits 1 before any suite runs.

### The smoke cases

The smoke cases live in the framework ([src/test/smoke.js](../../packages/web/src/test/smoke.js)) and reach a target through `smokeCases()` on the test door: the runner cannot reach a suite file inside an installed package. Every verb scaffolds `test/smoke.test.js`, one call:

```js
// test/smoke.test.js
const { smokeCases } = require('@omega.js/web/test');

smokeCases();
```

`smokeCases()` registers one `describe('smoke')` over the target in the cwd. Each case reads only what the build wrote there, `dist/` and `.omega/asset-manifest.json`, and checks with `node:assert/strict`. Five cases, in this order:

| Case | What must hold |
|---|---|
| `the build wrote pages` | the build produced at least one HTML page in `dist/` |
| `404.html renders through the theme root layout` | `dist/404.html` exists (the guaranteed default page; consumers own their home page) **and** carries `data-theme-id` |
| `the manifest's js.main bundle exists` | the asset manifest names a `js.main` bundle and the file is on disk in `dist/` |
| `every internal link resolves` | the [internal link check](#the-internal-link-check), pictures included ([#430](https://github.com/omegajs-dev/omega/issues/430)) |
| `the built output audits clean` | the [four audit checks](#the-built-output-audit-checks): page meta, anchor fragments, image `alt`, sitemap orphans ([#468](https://github.com/omegajs-dev/omega/issues/468)), stale exceptions included |

A failing case's message lists every offender. A failed case stops no other case, and your suites still run: one run names every break.

### The internal link check

- **Every link and picture of a built page must land on something the same build wrote** ([src/link-resolver.js](../../packages/web/src/link-resolver.js)). `npx omega test` runs the check and fails on what it finds. A website's deploy runs it right before it publishes, and only warns ([deploys.md](../shared/deploys.md#the-verb--omega-deploy-on-every-target)).
- **It reads** `href`, `src`, `poster`, each address in a `srcset`, and the ones in `data-lazy`, where what loads late has its address: `@src`, `@srcset` and `@bg`.
- **An address resolves** by omega's flat, extensionless URL contract: `/foo` is served by `dist/foo.html` or `dist/foo/index.html`, an asset path is the file itself, a relative value resolves against its emitting page's directory, and a trailing slash is the same page.
  - A directory is **not** a page: `/blog` needs `blog.html` or `blog/index.html`, never just `dist/blog/`.
  - Names are compared letter by letter, capitals too, so a Mac answers as GitHub's runner does: `IMG_1.JPG` is not `IMG_1.jpg`.
  - A code such as `%20` or `&amp;` is read as the character it stands for, and an exception is written with the character `&`.
  - A mounted project site (a build stamped with a path prefix) is read at its own base path. An address of the site without that path is dead, and a dead one is reported by its SITE url, the form the exception file is written in ([#755](https://github.com/omegajs-dev/omega/issues/755)).
- **What leaves the site is skipped**: anything with a scheme (`https:`, `mailto:`, `tel:`, `data:`, a brand's own app protocol), a protocol-relative host, or a bare `#fragment`.
- **What a page only shows is no link** ([#521](https://github.com/omegajs-dev/omega/issues/521)): an address counts where it stands in a tag. Code in a `<pre>` or in a sentence, a comment and the text of a `<script>` are not read.
- **A picture is one line and one exception.** omega writes eight addresses for one: four sizes, each in its own format and as `.webp`. A picture that is gone is named by its own address. One that lacks a size is named by that size, since a browser that picks it does not fall back.
- **Not read**: a picture that a script or a stylesheet asks for, and the one a shared link shows (`og:image`). A post's is the same file as on its page.
- **To put a post's main picture right**, one of three:
  - put the file in the post's folder ([which file omega takes](template-kit.md#pictures-and-videos));
  - name the file that is there: `post.image: "/assets/images/blog/post-12/cover.png"`;
  - say it has none: `post.image: false`. The post then gets omega's panel for a post with no picture.

**Exceptions are a last resort, declared per SOURCE PAGE** in `config/link-exceptions.json5` at the target root. No file at all is the state a brand should be in:

```json5
{
  // #488: the tag cloud links a slug the taxonomy page is not emitted at.
  'blog/tags.html': ['/blog/tags/a-and-r'],
}
```

- The key is the dist-relative page emitting the link; the values are the site-absolute URLs it may leave unresolved, a picture's own address among them. **Any other page linking at the same URL still fails**, so a brand page never rides on a declared gap.
  - A post's main picture also stands on the blog's lists, so a line in the post is shorter than its exceptions.
- **A declared exception that has started resolving is itself a failure.** An exception standing over a fixed link is a mask over the next regression at that URL, so the list has to shrink when the break is fixed. It fails `npx omega test`, and a deploy does not name it.
- The file is json5 ([#490](https://github.com/omegajs-dev/omega/issues/490)) because an exception has to carry the reason it exists **beside it**, in a comment. A rationale kept in a worksheet somewhere never travels with the list.
- `'page.html': { links: true }` excuses every dead link of that page. It is stale once the page has none.
- A file that cannot be read fails `npx omega test`, naming the file and the fault, and is never a silently empty map. A deploy only warns of it: it checks no link then, and publishes all the same.
- A missing `config/link-exceptions.json5` is no exceptions; no other name is read.

### The built-output audit checks

Four more static scans of the same `dist/`, siblings of the link check in every way but one, since a deploy does not run them: same walk, same reading of a page's tags, same exception file, same "a declaration that has started passing is itself a failure" rule ([src/dist-audit.js](../../packages/web/src/dist-audit.js)). They are cheap and programmatic on purpose: the heavy audits (Lighthouse, HTML validation, spelling, page speed) cost minutes per run and stay out of this tier.

| Check | What must hold | Read off the build |
|---|---|---|
| `meta` | every page ships a non-empty `<title>` **and** `<meta name="description">` | `core/head.html` emits both tags on every page, so a `meta.title` that resolved to nothing ships empty and reads as present to any scan that counts tags. This one reads the value |
| `fragments` | every in-site `href="/page#id"` and `href="#id"` lands on an element the target page has | a fragment on a page the build never wrote is skipped: that is a dead LINK, and one break must not read as two |
| `alt` | every `<img>` carries an `alt` attribute | an EMPTY `alt` is the decorative declaration and passes, including the valueless `alt` the minifier collapses it to |
| `sitemap` | every indexable built page is listed in the emitted `sitemap.xml` | there is exactly ONE opt-out, and the check reads it off dist: a `noindex` page (#564 made noindex and sitemap membership one decision, and the engine stamps the flag on drafts, the `/test` dev surface, `/admin/` and redirect stubs too, and the translation pass stamps it on the SOURCE page an untranslated pair lands at its translated path, [translation.md](../shared/translation.md#web-omegajsweb)). A page that must stay out of the sitemap while telling crawlers to index it has no such state any more: make it noindex, or declare `sitemap: true` for it in the exception file. No `sitemap.xml` at all turns the check off |

Pages the build **copies** rather than renders are not audited: Firebase's self-hosted OAuth helpers under `/__/` are vendor markup no brand authored or may edit. A mounted project site is read at its own base path, off the `data-omega-path-prefix` stamp its pages carry.

**Exceptions live in the same `config/link-exceptions.json5`**, one list per check, on the page that OWNS the finding:

```json5
{
  // #430: an array is, and stays, the link check's list for that source page.
  'blog/tags.html': ['/blog/tags/a-and-r'],

  'legal/eula.html': {
    meta: ['description'],   // the tokens: 'title', 'description'
    alt: ['/assets/images/seal.png'],   // by src
    sitemap: true,           // `true` = the whole check on this page
  },

  // A fragment hangs off the page carrying the ANCHOR, not the pages linking
  // it: a hash that page routes in JS is right everywhere it is linked, and
  // 190 nav pages must not each declare the same thing.
  'careers.html': { fragments: ['#openings'] },
}
```

- The checks are `links`, `meta`, `fragments`, `alt`, `sitemap`. A name outside that set is a hard error: a typo that read as "no exception" would turn a declaration off silently.
- A list excuses those findings; `true` excuses the whole check on that page, and is stale the moment the page has nothing left to excuse.
- The hashes @omega.js/web's OWN pages route in JavaScript (the account page's `#billing` to `billing-section`, the contact page's `#chat`) cost a brand nothing: the framework declares them, in every language a translated copy is written to.

`@omega.js/web`'s own default pages resolve with **zero exceptions** ([#427](https://github.com/omegajs-dev/omega/issues/427), guarded by the framework suite's `default-page-links` test through the same resolver), so anything the check reports in a brand is the brand's.

### Web's own suite

- **Web's own `npm test` is `workkit test test`**: the kit's runner over `packages/web/test/`, each file with the package root as its cwd.
- The suites sit in folders named for what they test, so `npm test -- test/pages/account/*` runs one page ([the rule](../shared/testing.md#mirrored-suite-shape)). The top folders:
  - what a page is made of: `pages/`, `sections/`, `shell/`, `styles/`, `themes/`, `icons/`, `images/`, `content/`, `translate/`, `verts/`;
  - how a site is built: `engine/`, `bundle/`, `config/`, `scaffold/`, `package/`, `performance/`, `seo/`;
  - what runs in the browser: `runtime/`, `auth/`, `analytics/`, `monitoring/`, `dev-palette/`;
  - the verbs and the test door: `commands/` (with `build/`, `deploy/`, `dev/`, `migrate/` and `test/`) and `runner/`.
  - Support, not suites: `test/lib/` (helpers) and `test/fixtures/` (fixtures).
- The run names `test/` because `scaffold/test/smoke.test.js` is a target's suite, never the package's own.
- The package ships `test/`, so a web target reaches the same suites with `npx omega test --scope=framework`, from a published install as from the monorepo ([docs/shared/testing.md](../shared/testing.md#how-a-scope-runs)).
  - Its suites reach web through `dist/` and the vendored internals under `dist/vendor/`, never `../src`.
- **A case with a signed-in account** takes one of two roads:
  - `answerAccount(read)` in `test/lib/page/recorders.js` stands in for the client's listener on the record, for a page whose Firestore is not the case's subject. It answers a function that says the record has changed.
  - A suite on real emulators needs `firebase` and `java`. One that runs them under the framework's own rules, such as `test/pages/account/live-account.test.js`, runs only in the monorepo, since those rules are the backend's.

### How the files run

The kit's runner's own rules ([testing.md](../shared/testing.md), the kit's `docs/tests.md`):

- **Each file runs in its own process**, so one file's module state, env or `require.cache` never reaches another, with the folder the runner started in as its cwd: the target root, or the web package on a `--scope=framework` run and on web's own run.
- **Up to the machine's cores less one run at once.**
- **A file named `*.serial.test.js` runs alone, after every other file has ended.** Web's seven rebuild-polling suites under `test/commands/dev/watch/` carry the name, so they never share the machine with another file ([docs/shared/testing.md](../shared/testing.md)).
- **Each file's output prints whole, in sorted order**, so two files never interleave; the run ends on one totals line and the slowest files.
- **A case's limit is the kit's `CASE_TIMEOUT`** (120000 ms) unless its own `timeout` option says otherwise; a file's process lives at most the kit's `SUITE_TIMEOUT` (600000 ms) unless the file states its own with `suiteTimeout(<ms>)` ([shared/testing.md](../shared/testing.md#mirrored-suite-shape)).

### Flags

- `--filter=<text>` runs only the cases whose name holds the text; the build still runs.
- `--extended` sets `TEST_EXTENDED_MODE` for the run and prints the warning lines first.
- `--lane=<name>` is refused for every name, before the build: web owns no lane runner.
- `--scope=brand|framework|all` picks the scopes (above); an unknown value is refused naming the three.
- `--pool=<n>` is how many suite files run at once, handed to the kit: one fewer than the machine's cores when left off.
- The build step reads only the saved translations, `--extended` or not, and never calls a translation provider: a page with no saved translation ships untranslated, with the cold-cache warning. `--cached-only` is refused by name, like any flag a run does not take.
- A flag no run takes is refused by name, and nothing runs ([testing.md](../shared/testing.md#the-flags)).
- At a **brand root** `omega` hands over to `@omega.js/manager`, which runs this target's `npm test`; `npx omega test --target=web` picks it ([docs/shared/testing.md](../shared/testing.md#brand-root-cp94b)).

## Writing consumer tests

Every verb scaffolds the target's `test/` ([#818](https://github.com/omegajs-dev/omega/issues/818)), as backend, desktop and extension do: `test/README.md` names where a suite goes, `test/smoke.test.js` runs the smoke cases, and `test/_init.js` is the lifecycle hook, the last two copied once and yours from then on. The README is marker-merged: every verb rewrites its Default section from the framework's source (`scaffold/test/README.md`), and your notes, a list of your suites say, live under the Custom marker ([shared/agent-docs.md](../shared/agent-docs.md)).

| Directory | Runtime | Use for |
|---|---|---|
| `test/build/` | Plain Node | Config resolution and the built site in `dist/`: a page renders, carries the right content, links where it should |
| `test/pages/` | Node, with a real Chrome page per case | Page modules (`src/assets/js/pages/`): each runs in its own page through `casePage` from `@omega.js/web/test`, and the case checks in Node ([a page case](../shared/testing.md#a-page-case)) |
| `<brandRoot>/test/e2e/` | A real browser against the real local stack | End-to-end: the brand's own browser lane, run by `npx omega test` at the brand root before every target ([docs/manager/brand.md](../manager/brand.md)) |

The directory is a convention: every suite runs in Node. OMEGA Playground's website carries one suite of each (`brands/playground-omega/targets/web/test/`) plus the brand lane at `brands/playground-omega/test/e2e/auth-return.serial.test.js`.

A suite is one file per concern, registering its cases with `describe` and `test` from web's test door, `@omega.js/web/test`, and checking with `node:assert/strict` (web's own suites take the same door):

```js
// test/build/sitemap.test.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test } = require('@omega.js/web/test');

const DIST = path.join(__dirname, '..', '..', 'dist');

describe('sitemap', () => {
  test('the build emits a sitemap', () => {
    assert.ok(fs.existsSync(path.join(DIST, 'sitemap.xml')), 'dist/sitemap.xml is missing');
  });
});
```

- `npx omega test` runs the production build **before** your suites, so `dist/` is fresh: assert against it directly. Run `npx omega build` first when calling `node <file>` on one suite; a file run that way runs its own cases.
- **The door passes on everything `@omega.js/devkit/test` exports**: Node's `describe`, `test`, `before`, `after`, the kit's helpers (`mkTmp`, `run`, a case's `t.waitFor`) and devkit's (`ownEnv`, `captureConsole`, the rest: [devkit/index.md](../devkit/index.md#test-modules-srctest)). It adds `require`, `casePage`, `PAGE_CONFIG`, `loadModule` and `smokeCases`.
- **`casePage(options)`** opens a real Chrome page of the case's own and runs page modules in it: how a page case is written is [testing.md § A page case](../shared/testing.md#a-page-case).
  - The modules are bundled the way the asset build does it, with `__main_assets__/`, `@omega.js/client` and web's own dependencies resolved as in a build. Web's first-paint script runs ahead of them, as on every page, and `omega` is the real `@omega.js/web/runtime` instance, not yet initialized.
  - A suite initializes it with the door's `PAGE_CONFIG`, which turns off every service that starts requests or timers of its own: `{ ...PAGE_CONFIG, environment: 'production' }`.
    - Its brand has a backend. A case about a brand with none says `backend: false`, and one about push notifications turns `pushNotifications` on.
  - Web's own suites have `brandPage({ config, modules, stubs, ...casePage options })` (`test/lib/brand-page.js`), which opens the page, loads the modules and calls `omega.initialize(config)` when a config is named, as the client's own `clientPage` does.
  - They have `brandSite(config, { company, files })` (`test/lib/brand-site.js`) too: the website of a brand of the suite's own, built by the real loader and engine, each once per process. It answers every page by its address, and `/build.js` beside them.
  - Chrome is the one of the manager's own puppeteer, in a linked brand too ([which Chrome](../devkit/index.md#which-chrome)).
- **The door ships its types**, so an editor completes every word it hands out, with `require` and with `import`.
  - It checks them too, a wrong argument to `casePage` or `loadModule` an error as you type, in a file with `// @ts-check` on line 1 or a project with `checkJs` on.
  - Both need `@types/node` 22 or later, whose types the case functions keep.
- **Every suite file gets its own machine home from the door.** The door points `OMEGA_HOME` (and `CLAUDE_CONFIG_DIR`) at a scratch folder for the suite and every child it spawns, so a temp brand's config load never records a line in the developer's `~/.omega/brands.json` ([testing.md](../shared/testing.md)).
  - Under web's own `npm test`, a plain runner, the folder starts empty.
  - Under a brand's `npx omega test`, it starts with a copy of the brand list the verb runs on, so a brand's suite still finds its company. The verb itself keeps the real home.
- **Check with `node:assert/strict`**, taken from Node itself. A resource a case opens closes in `t.after(fn)` or an `after` hook; a file whose cases are steps of one flow wraps each with `steps()`.
- **`require(name)`** answers a module from `@omega.js/web`'s own module context, the twin of backend's `omega.require(name)`: `require('@omega.js/web/test').require('esbuild')` is web's copy, whether or not the brand installs one. A name web does not carry throws Node's own `MODULE_NOT_FOUND`.
- **`loadModule(modulePath, { omega, document, window }, { stubs })`** bundles one module (a page module under `src/assets/js/`, a path absolute or relative to the cwd) the way the asset build does, with `__main_assets__/`, `@omega.js/client` and web's own dependencies resolved as in a build, then evaluates it in-process and resolves to its exports (`default` carries the default export).
  - A new suite takes `casePage` instead, whose browser is real.
  - `import omega from '@omega.js/web/runtime'` answers the `omega` you pass, and `document` and `window` are your objects. Every key is optional, and every load is fresh.
  - The three stay in place until the test case ends, so work the module starts later (a dynamic `import()`, a timer) sees them too. A second load in the same case replaces the ones it passes.
  - Load inside the case, and await it there. A load in a `before` or `beforeEach` hook is put back when that hook ends, so the module's later work in a case no longer sees your objects. A load still running when its case ends is refused, and sets nothing.
  - Pass each object to `loadModule` rather than setting the global yourself: what you set before the load counts as the real value, and comes back when the case ends.
  - Cases that run in parallel in one file share the globals, so load in cases that run one after another.
  - `stubs` maps an exact import path to the source that import answers, ahead of every alias: `{ '@omega.js/client/modules/form-manager.js': 'export class FormManager {}' }` hands the module that class wherever it imports that path. A path the module never imports changes nothing.
  - A key is matched as the specifier text, so a relative one such as `'./icons.js'` answers that specifier from every importer in the graph, whatever folder the importer sits in.
  - A module is bundled once per module and stubs in a process; each call evaluates that bundle afresh, so a suite that loads one module per case pays for one bundle.
- **Name files `*.test.js`**: the suffix is the discovery signal across every OMEGA package ([docs/shared/testing.md](../shared/testing.md)). A `_`-prefixed file or directory is never a suite, and neither is a file without the suffix, so helpers and fixtures under `test/` are safe (`test/_helper.js`, `test/fixtures/data.js`). A suite that holds a fixed port or folder is named `*.serial.test.js` and runs alone.
- There is no boot harness on web: one module's browser proof is a `casePage` case, and a whole built page's goes in the brand's e2e lane.

**A brand's test never names a framework dependency; it asks web for it.** A library web carries reaches a page through the framework-deps hook in every bundle web builds, and reaches a suite through `require(name)` on the test door, so the brand declares no copy of its own and never leans on npm happening to hoist web's. A page module that imports framework code loads through `casePage`, never through an esbuild call and alias list of the brand's own: the aliases live once, in web.

## `test/_init.js`: pre-test lifecycle hook

`omega test` loads an optional `test/_init.js` and awaits its `setup()` **once, after the build and before the runner starts**, so before the smoke cases too (it is not itself a suite: without the `.test.js` suffix it is never discovered).

- It goes through devkit's one loader (`@omega.js/devkit/test/init-hooks`), the one backend, desktop and extension read, so the shape is one shape.
- The file **is an ES module whose one default export is a synchronous factory** (a factory that returns a promise stops the run), `export default (ctx) => ({ ... })`, called with `{ projectRoot }`, returning an object whose `async setup({ projectRoot })` seeds any fixture a suite needs.
- There is no `cleanup` hook and no `accounts` field: tests clean up after themselves.
- A hook that fails to load, is a `module.exports` file or a default export that is not a function (refused by name, `must be an ES module with one default export`), whose factory throws, returns a promise or returns a non-object, or whose `setup` throws, stops the run: the verb prints one line naming the file and the cause, no suite runs, and `omega test` exits 1.

```javascript
// test/_init.js
import fs from 'fs';
import path from 'path';

export default ({ projectRoot }) => ({
  async setup() {
    fs.mkdirSync(path.join(projectRoot, '.temp'), { recursive: true });
  },
});
```

## See also

- [docs/shared/testing.md](../shared/testing.md): the layered mantra, the verification tiers, the kit's runner, brand-root fan-out
- [docs/devkit/index.md](../devkit/index.md#test-modules-srctest): devkit's test door and `run-kit`
- [docs/web/index.md](index.md): the web framework guide
- [src/commands/test.js](../../packages/web/src/commands/test.js): the command itself
