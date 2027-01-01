# OMEGA Desktop (@omega.js/desktop)

> **Note for contributors and Claude:** This file is the guide for `@omega.js/desktop` — identity, top-level conventions, and a map to the deep references. It lives in the monorepo's `docs/` tree and is loaded on demand (the omega Claude plugin's hooks inject it by context; the map, `docs/omega.md`, is what every AGENTS.md imports, and only the manager ships the docs). The **meat** (per-subsystem APIs, edge cases, behavior tables, defaults lists) lives in the `docs/desktop/<topic>.md` files beside this guide. When extending or adding content, write it in the matching `docs/desktop/*.md` file and cross-link from here — do NOT inline it. If a topic doesn't have a doc yet, create one.

> **Mirrored structure:** the four framework guides (`docs/web/index.md`, `docs/backend/index.md`, `docs/extension/index.md`, and `docs/desktop/index.md`) mirror each other: shared sections (Supply-Chain Security, Development Workflow, File Conventions, Doc-update parity, etc.) appear in the **same order at the same position** across all four. When adding a section that applies to multiple frameworks, insert it in the same spot in all of them.

## Identity

OMEGA Desktop (@omega.js/desktop) is a comprehensive framework for building modern Electron desktop apps, the desktop of the OMEGA family beside @omega.js/web, @omega.js/extension and @omega.js/backend. Each process module's default export is ONE ready-made instance, `omega`. It provides a one-line-import bootstrap per Electron process, a modular feature library with file-based extensibility, a multi-platform build/release pipeline, and a built-in test framework.

## Recommended skills

- **`omega:desktop`** — the router skill from the omega Claude plugin. The inject hook loads it automatically in any project with `@omega.js/desktop` (and inside `packages/desktop` here); it points back to this guide + `docs/` (the SSOT).
- **`js:patterns`** — JavaScript/Node.js conventions: file structure, JSDoc, defensive coding (`?.` usage), template literals, `package.json` conventions. Auto-loads when creating new `.js` files or touching JS module structure.

## 🚨 READ @omega.js/client TOO

**@omega.js/desktop's renderer instance extends `@omega.js/client`'s base class**: `omega.auth`, `omega.storage`, `omega.bindings`, `omega.firestore` and the rest of the client are properties of the renderer's `omega`, beside `omega.desktop`, the preload's bridge to main. The client powers auth, Firebase, reactive `data-omega-bind` directives, analytics, error tracking, and utilities (`escapeHTML`, etc.). Any task that touches auth flows, Firestore reads/writes, subscription resolution, push notifications, or DOM bindings means you are working with @omega.js/client as much as with @omega.js/desktop.

**Required reading:**
- **`docs/client/index.md`** (in the framework monorepo) — the client guide: identity, module list, conventions
- **`node_modules/@omega.js/manager/docs/client/`** — module deep references (Auth, Bindings, Firestore, Notifications, etc.)

## Quick Start

### For Consuming Projects

1. `@omega.js/desktop` is the desktop target's devDependency (onboard declares it in `targets/<name>/package.json`); `npm install` at the brand root installs it. Every verb below runs at the brand root with `--target=<name>` naming the desktop target, and inside `targets/<name>/` the same verbs run in place (`npm start`, `npm test`, `npx omega build`) while a brand-wide verb refuses and prints the root form ([docs/manager/brand.md](../manager/brand.md) § Verbs); a standalone project is its own root, where the same verbs run bare and as its `npm start` / `npm run <script>` package scripts
2. There is no setup step ([#675](https://github.com/omegajs-dev/omega/issues/675)). The project scaffolds itself on the first verb below — `ensureTarget()` writes `config/omega.json5`, `src/main.js`, `src/preload.js`, per-window renderer entries, and integrations skeletons in `src/integrations/{tray,menu,context-menu}/index.js`, idempotently and silently once the target is converged.
3. `npx omega dev --target=<name>`: the dev loop, what the target's `start` script (`omega dev`) runs: clean, then the gulp default task (build, then `electron .`). The `--` flags it is given ride to the gulp lane, so `npm start -- --remote-debugging-port=9222` and `npm start -- --debug` reach it as before
4. `npx omega build --target=<name>`: local production build (compiles bundles only, no installer)
5. `npx omega package --target=<name> --quick`: fast packaged build for the host platform/arch only (~30s, skips DMG/zip/universal/notarize). Smoke-test packaged-mode behavior locally. Quick mode runs end-to-end (#117) and means exactly ONE thing since [#737](https://github.com/omegajs-dev/omega/issues/737): the trimmed electron-builder phase. `clean` no longer keeps `dist/` and `release/` for it, the "next run is incremental" that justified keeping them was never true (every bundle was rebuilt anyway), and a cold esbuild bundle of all three targets is ~1s.
6. `npx omega package --target=<name>`: full local production package, of whatever the `platforms` declaration says the brand ships (by default DMG/zip on mac, NSIS on windows, deb+AppImage+snap on linux). ~3min on mac.
7. `npx omega release --target=<name>`: signed + published release (requires certs)
8. `npx omega test --target=<name>`: runs the target's own suites in its `test/`, never the framework's
   - `npx omega test targets/<name>/test/build/config.test.js`: run suites by path (a file, a folder or a quoted glob), read from the folder the command runs in, so at the brand root a path picks its target
   - `npx omega test --target=<name> --scope=framework`: run @omega.js/desktop's shipped suites against the target; `--scope=all` runs the target's, then the framework's
   - `npx omega test --target=<name> node_modules/@omega.js/desktop/test/build`: run only the framework suites under that folder, against the target
   - `--filter=<text>` runs only the cases whose name holds the text, in every chosen scope
   - `--pool=<n>` takes only 1, since each in-app suite file holds the app
   - `npx omega test --target=<name> --extended` (or `TEST_EXTENDED_MODE=true`) opts into tests that hit real external services (Firebase, analytics, update feeds), off by default. `TEST_EXTENDED_MODE` is the shared, unprefixed env var across @omega.js/backend, @omega.js/extension, UJM, and @omega.js/desktop; it propagates to every spawned test environment and prints a warning when on. See [docs/desktop/test-framework.md](test-framework.md#extended-vs-normal-mode).

### For Framework Development (This Repository)

> **🚫 NEVER use `npx omega ...` from the framework repo.** `npx omega` is for CONSUMER projects only (where the bin is linked in `node_modules/.bin/`). From the framework repo, use `npm test`, `npm start`, etc. — the `scripts` in `package.json` call the local `bin/` directly. This applies to ALL four OMEGA frameworks (@omega.js/backend, UJM, @omega.js/extension, @omega.js/desktop).

1. `npm install`
2. `npm start` — watch + compile `src/` → `dist/` via prepare-package
3. Test in the **designated test consumer**: [`brands/playground-omega/targets/desktop`](../../brands/playground-omega/targets/desktop), the desktop target of the standing in-repo test brand, is @omega.js/desktop's consumer for validating framework changes end-to-end ([docs/shared/brands.md](../shared/brands.md)). Its `@omega.js/desktop` spec is a `file:` path into this monorepo, so it runs this working tree's build with no linking step (the root `npm start` keeps that build current). Run its verbs at the brand root: `cd brands/playground-omega && npx omega test --target=desktop`.
4. `npm test` — runs the framework's own suites

## Architecture

### The consumer entry

Each Electron process's module exports ONE ready-made instance, `omega`; the class is exported by name (`Omega`) for tests only, and a consumer never writes `new`:

```js
// src/main.js
const omega = require('@omega.js/desktop/main');        // auto-loads JSON5 config
omega.initialize().then(() => { const { logger, windows } = omega; });

// src/preload.js
const omega = require('@omega.js/desktop/preload');     // exposes window.desktop
omega.initialize();

// src/assets/js/components/<view>/index.js
import omega from '@omega.js/desktop/renderer';
omega.initialize().then(() => { const { logger, desktop } = omega; });
```

`initialize()` returns the instance, and `omega.ready` is the same promise, so a module that did not call it can still await it. In main, `omega.initialize()` runs a fixed boot order (startup → ipc → storage → theme → fontawesome → sentry → protocol → deepLink → appState → context → usage → whenReady → autoUpdater → tray/menu/contextMenu → startup → auth → remoteConfig → remoteScripts → analytics → push → restartManager → windows). One boot guard times it from the first step to just before `auth`: a boot that has not got there in 60 s writes `boot did not finish within 60 s; last step: <name>` to `runtime.log` and exits non-zero. A brand quits through `omega.quit()` (or `omega.relaunch()`), which, while a duplicate a `second-instance` event named is still alive, waits for it to exit first, 5 s at most. See [docs/desktop/boot-sequence.md](boot-sequence.md) for the full ordered list + rationale, and [docs/desktop/deep-link.md](deep-link.md#quitting-from-a-second-instance-handler) for the quit.

### The instance (`omega`)

- **main**: every lib is a plain property: `omega.windows`, `tray`, `menu`, `contextMenu`, `ipc`, `storage`, `deepLink`, `autoUpdater`, `appState`, `startup`, `protocol`, `theme`, `fontawesome`, `context`, `usage`, `remoteConfig`, `remoteScripts`, `restartManager`, `analytics`, `push`, `sentry`, `logger`, plus `config`, the environment helpers, the URL helpers (`getApiUrl()`, `getWebsiteUrl()`), `quit()`, `relaunch()`, `request(url, options)` (the client base's harmonized API fetch, carrying a fresh Bearer token from main's session when signed in) and `require(name)`.
  - `omega.auth` is the signed-in account: `.user` (always a `User`), `.getUser()` (the same, once it is known who that is), `.settled` (the promise main code waits on), `.state`, `.listen()`, `.signIn()`, `.finishSignIn(url)`, `.signInWithCustomToken(token)`, `.signOut()`, `.getIdToken()` ([docs/desktop/auth.md](auth.md)).
- **preload**: exposes `window.desktop` through `contextBridge`; `omega.logger` and the environment helpers.
- **renderer**: `@omega.js/client`'s base class (`omega.auth`, `omega.storage` the page store, `omega.bindings`, `omega.firestore`, ...) plus `omega.desktop`, the preload's bridge under main's names: `omega.desktop.{ipc,storage,theme,fontawesome,autoUpdater,analytics,context,usage,remoteConfig}`. `omega.desktop.storage` is the app store, async over IPC.
  - `omega.auth.signIn()` and `omega.auth.signOut()` sign the whole app in and out through main ([docs/desktop/auth.md](auth.md)).
  - `omega.jobs` starts and follows a [background job](../backend/background-jobs.md#on-the-page) of the backend. Main has no Firestore, so it has none: a window follows the job.
  - `omega.payment` has the brand's [prices and plans](../client/modules.md#payment-paymentjs), `omega.payment.formatPrice(999)` say. Main has none.
  - The renderer carries the same auth click triggers as the extension's pages: `.omega-signin` and `.omega-signout` run those two, and `.omega-account` opens the website's `/account` page in the user's browser.

### Lib modules

`src/lib/*.js`: every Electron concern its own module. Each exports one object with `initialize(omega)`, and main hangs it on the instance by name. Deep dive per module: see `docs/desktop/<lib-name>.md`. Authoring guide (initialization contract, adding a new lib, flat-vs-split): [docs/desktop/lib-modules.md](lib-modules.md).

| Module | Description |
|---|---|
| `ipc` | typed channel bus, single registration point |
| `storage` | electron-store wrapper, sync main / async renderer via IPC |
| `theme` | system-aware appearance: `nativeTheme.themeSource` ('system'/'light'/'dark'), persisted override, live `<html data-bs-theme>` in every renderer via matchMedia |
| `window-manager` | lazy-creation registry, bounds persistence, Discord-style hide-on-close, inset titlebar, dock-show on first window, re-surface on user re-launch |
| `tray` / `menu` / `context-menu` | file-based definitions; unified id-path API; default templates with id-tagged items |
| `startup` | `mode: 'normal' \| 'hidden'`; `'hidden'` bakes `LSUIElement: true` for zero dock bounce |
| `app-state` | storage-backed launch flags + crash sentinel |
| `protocol` | single-instance lock + the app's link types, `brand.id` and those under `protocols`; `protocol.singleInstance: false` skips the lock for a CLI-shaped app whose every launch is its own short process ([docs/desktop/deep-link.md](deep-link.md)) |
| `fontawesome` | serves the bundled icon SVGs to renderers over IPC (`desktop:fontawesome:get`); the renderer auto-renders `fa-*` markup ([docs/desktop/fontawesome.md](fontawesome.md)) |
| `deep-link` | the roads a link takes into the app (mac, win, linux, closed or open), the main window it brings up, omega's own routes. The routes, the order and the wait are @omega.js/client's one listener ([docs/client/deep-link.md](../client/deep-link.md)) |
| `auth` | `omega.auth`: main = source-of-truth Firebase Auth, renderers reflect via IPC; session persists via `auth-persistence`. Main reads its account itself at a start and a sign-in, then renderers push each change, so its `omega.auth.user` is the same `User` |
| `sign-in` | the desktop's part of the one sign-in every target runs on: the website opens in the person's browser, and the answer comes back over the app's own link, or in development over a local server ([docs/desktop/auth.md](auth.md#signing-in)). It is no property of the instance: `omega.auth.signIn()` starts it |
| `auth-persistence` | main-session vault (default: safeStorage OS-keychain encryption; `omega.authPersistence` config) |
| `dev-palette` | the yellow DEV tab and its panel on the main window, in development alone: who is signed in and on which plan, "Switch account" through the local website, a brand's own sections ([docs/desktop/dev-palette.md](dev-palette.md)) |
| `auto-updater` | electron-updater wrapper, idle-aware install, 30-day pending gate, dev simulation |
| `sentry` | `@omega.js/monitoring` — the shared error-reporting contract, auto auth attribution, dev-mode gating |
| `templating` | the page-vars assembly for `gulp/html`; its `{{ }}` tokens render through devkit's one renderer, `@omega.js/devkit/tokens` ([docs/devkit/index.md](../devkit/index.md)), and a token nothing resolves fails the build naming the view and the token, as on extension ([docs/desktop/templating.md](templating.md)) |
| `context` | runtime info: `omega.context.{geolocation,client,session,app}` |
| `usage` | `opens` / `hoursTotal` / `hoursThisSession`; crash-safe |
| `remote-config` | "Hot config" fetched from `${brand.url}/data/resources/main.json`, polled hourly |
| `remote-scripts` | Emergency remote code execution: OPT-IN (`remoteScripts.enabled: true`) + https-only; fetches `${brand.url}/data/scripts/main.js`, content-hash dedup, async `omega` + `require` in scope |
| `analytics` | GA4 Measurement Protocol; cross-platform `uuidv5` identity; the app's ONE sender — renderer events forward here over IPC ([docs/desktop/analytics.md](analytics.md)) |
| `push` | `omega.push.send()`: notifications to the brand's phone apps, straight at Apple, from the owner's own computers alone ([docs/desktop/push.md](push.md)) |
| `restart-manager` | external guardian app for crash relaunches — localhost HTTP protocol v1 (register/heartbeat/deregister), silent install when missing (mac zip / win NSIS `/S` / linux AppImage; RM self-updates via its own @omega.js/desktop autoUpdater); split dir ships the protocol SSOT the RM app imports |

### File-based feature definitions

Trays, menus, and context-menus are NOT defined in config: they're defined in JS files the consumer authors at fixed conventional paths (`src/integrations/{tray,menu,context-menu}/index.js`). To opt out, call `omega.{tray,menu,contextMenu}.disable()` at runtime. Each file is an ES module (`export default`; a `module.exports` file is refused by name) whose default export is one function of an object: `({ omega, tray })`, `({ omega, menu, defaults })`, and `({ omega, menu, params, webContents })` for the context menu, called per right-click.

All three ship sensible default templates and share a unified id-path API (`.find/.has/.update/.remove/.enable/.show/.hide/.insertBefore/.insertAfter/.appendTo`), implemented once in `src/lib/_menu-mixin.js`. See [docs/desktop/tray.md](tray.md), [docs/desktop/menu.md](menu.md), [docs/desktop/context-menu.md](context-menu.md).

- A fourth file, `src/integrations/dev-palette/index.js`, adds your own sections to the DEV panel. It registers them as it loads and exports nothing ([docs/desktop/dev-palette.md](dev-palette.md#sections-of-your-own)).

### Windows

@omega.js/desktop does NOT auto-create any windows. Consumers call `omega.windows.create('main', { show: !startup.isLaunchHidden() })` from inside `omega.initialize().then(...)`. Inset titlebar by default; Discord-style hide-on-close on `main`; auto re-surface on user re-launch. See [docs/desktop/windows.md](windows.md).

On web a page is a file under `src/pages/` and on backend a route is a file under `src/routes/`, so dropping the file is the whole declaration. A desktop view folder under `src/views/` does nothing until `omega.windows.create()` names it from `src/main.js`, because a window carries create options a file cannot, and nothing auto-registers a view.

### Icons

Convention-only. Drop PNGs at `config/icons/<platform>/<slot>.png` (`mac`, `windows`, `linux`: the one vocabulary, #867) or `config/icons/global/<slot>.png` (universal fallback). Resolution per slot: platform → global → (Linux only) windows → bundled default. The app slot tries the brand's `assets/logo/brandmark.svg`, then its company's, before the bundled default, rasterized into `dist/config/icons/`, never into the target; the tray and dmg slots never take it. Ship @2x native size only; @omega.js/desktop downscales the @1x sibling via sharp. macOS tray input is `tray.png` (consumer-friendly); @omega.js/desktop renames the dist output to `trayTemplate.png` for OS dark-mode auto-inversion. No `app.icons` config block. See [docs/shared/icons.md](icons.md).

### Build system

prepare-package copies `src/` → `dist/`; gulp orchestrates esbuild (3 bundles, all bundled) + electron-builder. The bundler is @omega.js/devkit's ONE `bundle()` wrapper since [#737](https://github.com/omegajs-dev/omega/issues/737): webpack and its loaders are gone from desktop, and the task went with the name: `src/gulp/tasks/bundle.js`, gulp task `bundle`, log tag `[@omega.js/desktop:bundle]`. An ESM-only dependency bundles into main and preload like any other: both are CommonJS output, where the wrapper keeps `import.meta.url` answering ([#906](https://github.com/omegajs-dev/omega/issues/906)), so a package that opens a require of its own with `createRequire(import.meta.url)` runs bundled instead of throwing at boot. `gulp/build-config` generates `dist/electron-builder.yml` + `dist/config/entitlements.mac.plist` from @omega.js/desktop defaults + consumer config. What the app SHIPS is one declaration, `platforms.<mac|windows|linux>.formats.<dmg|nsis|deb|appimage|snap>` ([#867](https://github.com/omegajs-dev/omega/issues/867)): presence = enabled, every format defaults on, `false` drops one, and the electron-builder target lists derive from it. Artifact names carry NO version (`<Product>-mac-dmg.dmg`) and come from @omega.js/config's `platforms.js`: the ONE table the website's `/download/<platform>/<format>` URLs read too ([#620](https://github.com/omegajs-dev/omega/issues/620)), so `/releases/latest/download/<asset>` is permanent and a desktop release never touches the site. The `.deb` target's two required metadata facts come from the BRAND ([#872](https://github.com/omegajs-dev/omega/issues/872)): `linux.maintainer` from `brand.name` plus `brand.contact.email`, and the homepage from `brand.url` through `extraMetadata` (electron-builder reads it off the app manifest, never off its own config); a brand missing either fails at config generation, naming the key, instead of at package time after the AppImage has already uploaded. Strategy-pluggable Windows signing (`platforms.windows.signing.strategy`: `self-hosted` | `cloud` | `local`), whose value is also what the env schema gates each signing credential on, so the walk asks for one strategy's set and no other's. The strategy set (`self-hosted` first, the default) and the cloud provider set (`platforms.windows.signing.cloud.provider`: `azure` | `sslcom` | `digicert`) are declared ONCE, in @omega.js/config's `windows-signing.js` with the default as `DEFAULT_WINDOWS_SIGNING_STRATEGY` ([#1014](https://github.com/omegajs-dev/omega/issues/1014)): the config schema's two enums, `sign-windows`, `validate-certs`, the build's default, the release workflow's strategy step and the manager's runners check all read them, and `validate-certs` takes each provider's required keys from the env schema's `requiredWhen` gates (`windowsCloudProviderKeys()` in `platforms.js`, beside `windowsSigningKeys()`), never a list of its own. No cloud provider signer ships yet, so `sign-windows` refuses the `cloud` strategy naming the provider, and an unknown strategy or provider fails listing the supported set. See [docs/desktop/releasing.md](releasing.md) for the whole release contract (one public repo, always `<brand.id>-releases`, the survivor + never-reuse rules, the asset table), [docs/desktop/build-system.md](build-system.md), [docs/desktop/installer-options.md](installer-options.md), [docs/desktop/signing.md](signing.md).

The ACCENT comes from the config, not from a literal a consumer keeps in sync
([#912](https://github.com/omegajs-dev/omega/issues/912)): `gulp/sass` renders
`dist/assets/scss/_brand.scss` from `brand.color` before every compile, carrying
`$primary` (what Bootstrap's color ramp derives from) plus a `ramp` mixin of the
runtime `--omega-accent` family, and the scaffold's `main.scss` reads both,
`@use 'brand';` above the framework import and `@include brand.ramp;` below it
(below, because a used module's css emits at its load position, ahead of the
token sheet the ramp has to beat). An app that wants an accent of its own sets
`targets.<name>.brand.color`. Same renderer @omega.js/extension writes and the same
ramp web inlines into its `<head>`: [shared/theming.md](../shared/theming.md).

- **A brand's parent company is credited when the loader's `company.credit` is true** ([#1079](https://github.com/omegajs-dev/omega/issues/1079)), the one answer the web footer reads too: the brand names a company other than itself and its name resolved. The line prints `company.name`.
  - With no `app.copyright` in config, `gulp/build-config` writes the electron-builder `copyright` and `win.legalTrademarks` as `© <year> <brand> by <company>`, the footer's wording.
  - With no parent they stay `© <year>, <brand>`, and a set `app.copyright` is used as written either way.
  - The default About view shows one `by <company>` line under the product name, linked to `company.url` when it is set; the link opens in the system browser.
  - `src/views/about/index.html` carries the line hidden, and `src/assets/js/components/about/index.js` fills it from the renderer's `config.company`.
  - Both files are consumer-owned once scaffolded, so an app scaffolded before this keeps its own About view until it copies the two.

### Signing material is READ IN PLACE, and the paths derive ONCE ([#891](https://github.com/omegajs-dev/omega/issues/891))

Nothing copies signing material into a target. Each signing file is read where its env schema row says it lives ([config.md](../shared/config.md#what-a-row-says-of-a-file-a-sign-in-or-a-permission)): the brand's own `.omega/certificates/apple/` first, then the same path in its company's tree when the brand names one with `company: { id }` and that company is on this machine ([#677](https://github.com/omegajs-dev/omega/issues/677)), so a brand signs with each file it holds and with the company's for the rest. The manager's disperse `certs` operation, devkit's `deliverCerts()` and desktop's `deliver-certs.js` are all gone with the copy: one fact, one home, and no dispersed duplicate a build could silently sign with after the tree moved on.

`CSC_LINK` and `APPLE_API_KEY` DERIVE from that tree, ONCE, at the desktop env load ([src/utils/load-env.js](../../packages/desktop/src/utils/load-env.js), over `@omega.js/devkit/signing-env`), which both boots call: the CLI (`src/cli.js`) and gulp (`src/gulp/main.js`, its own process under `npm start`). `CSC_LINK` takes the tree's `certificates/DEVELOPER_ID_APPLICATION_G2.p12` when `CSC_KEY_PASSWORD` OPENS it, `APPLE_API_KEY` takes its `AuthKey_<APPLE_API_KEY_ID>.p8`, and both are ABSOLUTE paths. A value somebody typed always wins, and a typed path is turned into the full path of its file there too: the target's own, else the brand's, else its company's ([signing.md](signing.md#a-file-with-another-name)). A file of the tree that exists and cannot be used prints one line and leaves the key unset (electron-builder's Keychain discovery stays the default), and no provisioning profile derives at all: Developer ID is direct distribution and needs none. The build, `validate-certs` and the deploy precheck's secret publish then READ that one answer, which is what ended the split where the build signed fine and `validate-certs` stopped the deploy on `Found .p12 in config/certs/ but CSC_LINK env var is not set`.

`CSC_LINK`, `CSC_INSTALLER_LINK` and `APPLE_API_KEY` each take three shapes, a path, a web address, or the file itself as base64, told apart by one function (`signingValueKind` in `@omega.js/devkit/signing-env`), and the `validate-certs` precheck reports the non-file shapes instead of statting them ([#872](https://github.com/omegajs-dev/omega/issues/872)). ON THE RUNNER the target's `config/certs/` is still the decode target: the generated `build.yml` writes the pushed `CSC_LINK` and `APPLE_API_KEY` back to disk there and points both keys at the files. It decodes each mac secret only when that secret EXISTS, and a MISSING one exits 1 naming `omega deploy` (whose precheck pushes them): a mac build `omega deploy` ships is always signed and notarized, so the leg stops instead of publishing an unsigned app. The linux and windows legs blank every mac signing file and its password outright, and their `validate-certs` run skips the mac rungs entirely with one line ([#891](https://github.com/omegajs-dev/omega/issues/891)), because no leg but the mac one signs for mac: rungs about credentials that leg deliberately blanked are two warnings nobody can act on.

**Signing, and then the PROOF** ([#891](https://github.com/omegajs-dev/omega/issues/891)). Every rung of the mac lane fails loudly, and the last two prove their work instead of assuming it:

| Rung | What it refuses to pass |
|---|---|
| `validate-certs` (deploy precheck, and inside `publish`) | STRICT on macOS: an unset `CSC_LINK` or `APPLE_API_KEY` (which means the signing TREE holds no such file, and the line names both tier paths it looked in), a `CSC_LINK` or `CSC_INSTALLER_LINK` pointing at a missing file, no `CSC_KEY_PASSWORD`, a `.p12` the password will not open, no Keychain `Developer ID Application` identity on a run whose `CSC_LINK` names no certificate (electron-builder imports a `CSC_LINK` `.p12` into its OWN temporary keychain, so the login keychain is only asked when discovery is what will sign), or an EXPIRED certificate. Under 30 days is a warning: it still signs. The unsigned findings are ERRORS only when the config declares `certificates.providers.apple`, the same gate the env schema's `requiredWhen` uses |
| `push-secrets` (the precheck step, never a verb) | A signing key the schema marks required for this brand (the mac set once `certificates.providers.apple` is declared) that the `.env` cascade resolves EMPTY stops the deploy listing every one, and publishes NOTHING: the step is `fatal` on all four frameworks. `CSC_LINK` and `APPLE_API_KEY` are DERIVED from the signing tree first, so the refusal means the artifact is missing, and its line names both tier paths plus `omega manage --service certificates` rather than a path to paste. A signing path somebody typed that names no file, or climbs out with `../`, stops it the same way, naming each place it looked |
| `afterSign` hook ([src/hooks/notarize.js](../../packages/desktop/src/hooks/notarize.js)) | A non-darwin build is the ONE skip. Missing `APPLE_API_*` THROWS; an app whose `codesign -dv` report carries no `Developer ID Application` authority THROWS (notarytool rejects the ad-hoc signature an identity-less build leaves behind). After notarizing it runs `xcrun stapler staple`, then PROVES it with `xcrun stapler validate` and `spctl --assess --type execute -vv`, and throws unless both accept |
| `artifactBuildCompleted` hook ([src/hooks/notarize-artifacts.js](../../packages/desktop/src/hooks/notarize-artifacts.js)) | Each `.dmg`, BEFORE electron-builder uploads it (this hook is awaited before the `artifactCreated` the publisher listens on; `afterAllArtifactBuild` fires after every upload is queued, and run 34738410986 published an unstapled image from there): `xcrun notarytool submit --wait` with the same API key triple, `stapler staple`, `stapler validate`, `spctl --assess --type open --context context:primary-signature -vv`. The ticket stapled to the app INSIDE an image is not stapled to the image, and a user's Mac assesses the image first, by the image's OWN signature: the generated config sets electron-builder's `dmg.sign`, so the image carries the Developer ID signature that assessment reads (an unsigned image is refused after a clean notarize and staple) |

Both hooks run every command through one small runner (`src/hooks/lib/notarize-tools.js`) that a test replaces with a fake `xcrun`/`spctl`, and each one reads the tool's own report, stdout and stderr whatever the exit code: anything but the words that mean success throws with the tool's own verdict in the message, so the release step never runs on an artifact Gatekeeper would refuse.

All three bundles strip `@dev-only` blocks in production builds — code between `/* @dev-only:start */` and `/* @dev-only:end */` is cut from the bundle, so dev warnings and simulation hooks (@omega.js/client's and the vendored themes' included) never ship. Dev builds keep them. The markers and the cut are one home, `@omega.js/devkit/strip-dev-blocks`; desktop, web and @omega.js/extension all reach it through the same `bundle()` composition (production builds only).

### Config flow

`config/omega.json5` (JSON5, in consumer; shared sections top-level + desktop settings under `targets.desktop`) → `build.getConfig()` (resolves via `@omega.js/config`: `targets.desktop` overlays the top level, brand-monorepo walk-up included), then applies derived defaults: `app.appId` ← `<certificates.providers.apple.bundleIdPrefix>.<brand.id>` with the brand id's dashes as dots, the very id the certificates service registers ([#909](https://github.com/omegajs-dev/omega/issues/909); no prefix declared, and it falls back to the reverse-domain of `brand.url`, then `app.<brand.id>`), `app.productName` ← `brand.name`) → injected into the NODE bundles (main, preload) at build time as an esbuild `define` of `OMEGA_BUILD_JSON` plus a banner that assigns the same literal to `globalThis`, and written for the RENDERER as the ONE `dist/build.js` every view's shell loads with its first script tag ([#743](https://github.com/omegajs-dev/omega/issues/743), the same file and the same load order web and the extension use). Runtime reads `OMEGA_BUILD_JSON.config` first (authoritative in packaged apps); dev falls back to resolving from disk.

The wrapper is the ONE shape every OMEGA browser surface bakes ([#894](https://github.com/omegajs-dev/omega/issues/894)): `{ config, package, mode, license, builtAt }`, with the build's own facts outside `config` and never part of the client contract. What goes INSIDE `config` differs by who reads the bundle:

| Bundle | `config` |
|---|---|
| main, preload | `mainConfig(resolved)` from `@omega.js/config`, as a `define` + banner in their own bundles: a page's sections and what main alone reads, such as `startup`. Anyone can unpack an app, so what only a build needs (`platforms`, `certificates`) stays out. A packaged app boots from this alone: the packer leaves the target's `config/` out |
| renderer | the browser subset, `clientConfig(resolved)` from `@omega.js/config` (the config guide's "The browser subset"), written to `dist/build.js` and loaded by the page template as `../../build.js` ahead of the view's own bundle. A renderer is a public surface: its bundle is readable from DevTools, so the GCP account facts, the signing certificates and the account admins are not in it, and the bundle itself carries no copy of the snapshot at all |

The build facts include `runtime: 'electron'` ([#896](https://github.com/omegajs-dev/omega/issues/896)): a packaged renderer is a browser with no Electron globals of its own, so @omega.js/client's sniff would answer `'web'` without the baked fact. `mode` is the three keys every surface records, `{ environment, build, publish }`; desktop's own `server` verdict stays inside `build.getMode()`.

Both halves carry the same name, so `renderer.js` hands `OMEGA_BUILD_JSON.config` to `@omega.js/client` exactly as an extension page and a web page do.

Required fields: `brand.id` + `brand.name`. Everything else has defaults. See [docs/desktop/installer-options.md](installer-options.md) for the full defaults table.

### Schema validation

Every field in `config/omega.json5` is declared in `@omega.js/config`: the shared OMEGA schema plus the desktop refinements (`TARGET_SCHEMAS.desktop`), vendored into `dist/vendor/config/` and exposed to consumers as `require('@omega.js/desktop/config')`. The check runs at boot (hard-fails `omega.initialize()` if invalid) AND in `build.getConfig()`, so every command that reads the config stops on a bad one. `gulp/audit` holds what the check cannot know: the files a build needs and an address for the releases repo. The schema is strict ([#859](https://github.com/omegajs-dev/omega/issues/859)): a key it does not declare, which is exactly what a typo or a legacy shape looks like, fails both naming `npx omega migrate`. The documented overrides stay open: `electronBuilder`, `windows`, `cdp`, `fileAssociations` and `protocols` under `targets.desktop`. The audit still prints the load's other warnings and counts them (`audit ok (1 warning)`, [#911](https://github.com/omegajs-dev/omega/issues/911)). See [docs/desktop/config-schema.md](config-schema.md).

### Cross-context helpers

The three process instances (main / preload / renderer) carry the shared helpers as methods, and the build module (`require('@omega.js/desktop/build')`) exports the environment four and `getVersion()` as plain functions: `isDevelopment()`, `isProduction()`, `isTesting()`, `getWebsiteUrl()`, `getEnvironment()`, `getApiUrl()`. Use these instead of grepping `process.env` ad-hoc. `getEnvironment()` returns `'development' | 'testing' | 'production'` (mutually exclusive), and the three `is*()` checks DERIVE from it; gate side effects on the INTENTIONAL check (`isProduction()` for prod-only, `isDevelopment() || isTesting()` for local-or-test); never `!isDevelopment()`.

**The local port chain** (env, then the baked `dev.ports`, then a loud miss, and the host each local URL carries) has one home, `@omega.js/client/modules/dev-ports.js`: [docs/shared/config.md § Port auto-allocation](../shared/config.md#port-auto-allocation-n7).

**The environment four are `@omega.js/config`'s ONE module** ([#817](https://github.com/omegajs-dev/omega/issues/817), the contract in full: [docs/shared/config.md](../shared/config.md)): `src/utils/mode-helpers.js` re-exports them beside desktop's own `getVersion()`, so all four frameworks hang the identical functions. They read ONE input and never guess: `OMEGA_ENVIRONMENT` in Node, and the baked `OMEGA_BUILD_JSON.config.environment` in a renderer (which has none). Nothing sniffs `app.isPackaged` or `NODE_ENV` any more, and a context with neither input throws by name rather than defaulting; the old default here was `production`, so a plain `npm start` bundled itself as a production artifact while @omega.js/extension's copy of the same function answered `development`. `src/build.js` names the input at load, from the lane (`OMEGA_BUILD_MODE` is production and wins over an inherited value; the test runners name `testing`; a bare dev boot is `development`), and `main.js` names it from the baked config for a packaged app that has no parent lane: a FALLBACK for the context with no input, never an override of a lane that named one ([#925](https://github.com/omegajs-dev/omega/issues/925)). A renderer has no `process` either, so the preload hands it the running word on `window.desktop.environment` and the renderer bootstrap applies it over the bake, which is how a test lane booting a production artifact answers `testing` in every context of that app. See [docs/desktop/environment-detection.md](environment-detection.md).

### Test framework

`npx omega test --target=<name>` runs the kit's test runner (`workkit test`) over the target's own `test/`, one suite file at a time, and ends on one totals line; `--scope=framework` runs @omega.js/desktop's shipped `test/` against the target instead, `--scope=all` both. A suite registers its cases with `describe` and `test` from `@omega.js/desktop/test` and checks with `node:assert/strict`. Four layers, each a folder: **build** (plain Node), **main** (`inApp('main', fn)`: the framework's harness app, main process), **renderer** (`inApp('renderer', fn)`: a hidden window on the harness page), **boot** (`inApp('boot', fn)`: the target's own built app, main process, or with `{ view }` one of its views). An in-app case runs in the app and returns plain JSON, and its check runs in Node on that value. The worked CONSUMER example is the playground desktop target's [`test/`](../../brands/playground-omega/targets/desktop/test) ([#811](https://github.com/omegajs-dev/omega/issues/811)): a build suite over its resolved config and boot suites over its real bundle, each asserting only what that project declares or wires. `inApp('boot', { view: '<name>' }, fn)` reaches the project's OWN views in the built app, so the page carries the project's real preload, IPC handlers and config ([#813](https://github.com/omegajs-dev/omega/issues/813)). A test run never touches the OS keychain (auth persistence is `none` on every layer, whatever the brand declares) and a boot that produces no harness output inside the budget fails with the last `runtime.log` line instead of hanging the runner ([#907](https://github.com/omegajs-dev/omega/issues/907)). The live sign-in is the root desktop auth file (`test/e2e/desktop-auth.serial.test.js`, tier 2d, in root `npm test`; alone, `npm test -- test/e2e/desktop-auth.serial.test.js` from the repo root): it signs in as its own persona the backend emulator seeds, found through the roster with the fixed test password, and asserts the deep link, main's bridge and the window state, then a sign-out in main that the renderer follows through the real broadcast; no suite reads a test credential ([one sign-in mechanism](../shared/testing.md), [#904](https://github.com/omegajs-dev/omega/issues/904)). See [docs/desktop/test-framework.md](test-framework.md), [docs/desktop/test-boot-layer.md](test-boot-layer.md).

### Test coverage

Every feature ships with tests at EVERY layer it has a surface in — logic (`build`/`main`), UI (`renderer` — real events on the real DOM), and end-to-end (`boot`). Skip a layer ONLY when the feature genuinely has no surface there (a pure build utility has no UI; a CSS-only tweak has no logic). "The logic test already covers it" is NOT a reason to skip the UI test — logic tests prove the logic, UI tests prove the wiring, boot tests prove the built artifact. Content gets none, and neither does what omega makes from it ([what needs no test in a brand](../shared/testing.md#what-needs-no-test-in-a-brand)). See [docs/desktop/test-framework.md](test-framework.md).

### Dev logs

Every gulp invocation tees stdout+stderr to `<projectRoot>/logs/dev.log` on `npm start` or `logs/build.log` on a production build/package (`OMEGA_BUILD_MODE=true`), chosen by build mode, path via `OMEGA_LOG_FILE`; disable with `OMEGA_LOG_FILE=false`. `npx omega test --target=<name>` likewise tees its output to `<projectRoot>/logs/test.log`, and `omega deploy` (with `omega release`, the dispatch it delegates to) streams the GH Actions run to `logs/deploy.log`. The packaged app's own `logs/runtime.log` (main + preload + renderer) sits beside them, and Windows signing appends `logs/signing.log`. When debugging via Claude, prefer `cat logs/dev.log` / `cat logs/test.log` over copy-pasting terminal scrollback; never restart the app to see output it already wrote. The runtime logger: [docs/desktop/logging.md](logging.md); the cross-framework tee contract and the full path table: [docs/shared/logging.md](../shared/logging.md).

### CDP debugging (Claude ↔ Electron)

`serve` forwards all `--` CLI flags to the Electron child process. Set `OMEGA_CDP_PORT=9222` (or pass `--remote-debugging-port=9222` via `--`) to expose Chrome DevTools Protocol on that port. Drive the running app with the built-in toolkit: `npx omega cdp --target=<name> status|eval|shot|capture|theme|relaunch|quit` (multi-target by URL substring; `relaunch` IS the dev iterate loop since serve has no watch), or via the `chrome-devtools-electron` MCP upstream for richer single-page interaction (click, fill, network, traces). See [docs/desktop/cdp-debugging.md](cdp-debugging.md).

## CLI

At a brand root, `npx omega <command> --target=<name>`: [docs/manager/brand.md](../manager/brand.md) § Verbs is where every verb runs, and a target folder refuses. A standalone project is its own root and drops the picker. Bare `omega` prints the listing. Every verb runs `ensureTarget()` first: the local scaffold the retired `omega setup` used to own ([#675](https://github.com/omegajs-dev/omega/issues/675)) ([the list](#what-ensuretarget-guarantees)). It writes no `.env` ([#678](https://github.com/omegajs-dev/omega/issues/678)): humans and the manager edit the brand root's `.env` and its company's, and a target `.env` is an optional per-key override you author yourself. The scripts it syncs spell the verb BARE (`omega build`, never `npx omega`), npm already puts `node_modules/.bin` on the path inside a script; the `npx` form stays canonical for docs and the terminal ([#748](https://github.com/omegajs-dev/omega/issues/748)). The gulp verbs get it from the `defaults` task; `test` and `deploy` call it themselves:

| Command | Description |
|---|---|
| `clean` | empty `dist/`, `release/`, `.cache/` and `.temp/` |
| `version` | print versions |
| `test` | run the target's own test suites (`--scope=framework` or `--scope=all` reaches the framework's) |
| `update` | dependency freshness report (installed/wanted/latest + patch/minor/major, a release your own npm would refuse as too new QUARANTINED); a bare run installs the safe set, `--dry-run` installs nothing and names what a real run would, `--major` explicit. Aliases: `-u`, `--update`. See docs/shared/updates.md in the Omega repo |
| `deploy` | the deliberate-deploy verb (see docs/shared/deploys.md in the Omega repo): dispatch the composed `build.yml`, or with `--direct` run `omega publish --local` right here for the HOST platform, pinned by test to CI's own `release:local` step ([#865](https://github.com/omegajs-dev/omega/issues/865)). With releases off, `--direct` says it built and published nothing. A `--platforms` value the host cannot build refuses under `--direct`, because a cross-platform build is CI-only ([#872](https://github.com/omegajs-dev/omega/issues/872)). A DISPATCH runs the NETWORK prechecks first: a line that names a newer omega (it installs none), `validate-certs`, repo provisioning, the secrets push, the two SIGNING ones fatal ([#891](https://github.com/omegajs-dev/omega/issues/891)); `--no-secrets` skips them all, and `--direct` never reaches them (a local deploy publishes no signing certs to the repo, #872). `--dry-run` RUNS the precheck too and sends nothing: the plan names the secret keys it would publish ([#895](https://github.com/omegajs-dev/omega/issues/895)). |
| `logs [runtime|dev|build|test]` | read one of the project's log files, `runtime` by default (alias `log`) |
| `help` | command listing (router built-in; also `-h`/`--help`) |
| `build` | clean + `gulp build`, with `OMEGA_BUILD_MODE=true` set in-process |
| `package` | clean + the electron-builder package (`--quick` for host platform/arch only) |
| `publish` | ship-credential check + `validate-certs` (strict) + full sign + notarize + GH release upload (`OMEGA_IS_PUBLISH=true`); `--local` cleans first. With [releases off](releasing.md#with-releases-off) it builds and signs the installers and uploads nothing |
| `validate-certs` | check the derived signing env, the cert file and its expiry, the notarization key, the Keychain identity. The mac rungs run on the mac leg only (#891). Auto-runs as an `omega deploy` precheck |
| `sign-windows` | strategy-aware EV/cloud/local signer; emits JSONL events for `runner monitor` |
| `runner monitor` | tails `omega-signing.log` and pretty-prints signing events |
| `launch` | launch a packaged app with clean env (strips `ELECTRON_RUN_AS_NODE`); auto-discovers `release/<platform>-<arch>/<App>.app`. Aliases: `mgr open` |
| `finalize-release` | `--signed-dir` uploads signed installers; `--publish` flips release Draft→Published. With releases off both end at once |
| `release` | trigger consumer's GH Actions Build & Release workflow, poll-stream logs |

See [docs/desktop/releasing.md](releasing.md) for the end-to-end flow.

### What `ensureTarget()` guarantees

- In this order, and a target that is already whole gets no write:
  1. **A real target.** The framework's own package is skipped, and a workspace root fails loudly.
  2. **`package.json`**: the omega scripts, `private: true`, `main` at `dist/main.bundle.js`, and `license: UNLICENSED` when it states none.
  3. **The Node version**: in a standalone project only, `.nvmrc` and `devEngines.runtime` in `package.json`, both from the config's `node.toolchain`.
  4. **Peer dependencies** (`gulp`, `electron`, `electron-builder`): installed when missing or behind. A major version behind installs nothing and prints the command to run by hand.
  5. **The defaults tree** (`src/defaults/`): a missing file is copied, and an existing one stays yours.
     - `.gitignore` and `test/README.md` are merged by section markers.
     - The workflow files and `config/certs/README.md` are rewritten from the framework's copy.
     - Inside a brand no `config/omega.json5`, `CHANGELOG.md` or `docs/` lands in the target, and the workflows go to the brand root.
  6. **`AGENTS.md`**: in a standalone project only.
  7. **The framework is a dependency of the target**: it fails when `package.json` does not list it.
  8. **Hook files**: a warning for each package a file under `hooks/` loads that the target never declared.
- What needs the network beyond that install (certificates, repos, secrets) is an `omega deploy` precheck: [releasing.md](releasing.md).

**The desktop leg of the brand root's `omega migrate`** ([#885](https://github.com/omegajs-dev/omega/issues/885)): this CLI carries no `migrate`. `npx omega migrate --target=<name>` at the brand root runs `@omega.js/desktop/migrate` in-process (`src/commands/lib/migrate.js`). It moves one folder: the old mac icon folder `config/icons/macos/` to `config/icons/mac/`, the one the icon resolver reads, through devkit's `migrateMove` (`due` in a bare run, `changed` under `--execute`, refused in both modes when `config/icons/mac/` already exists, nothing moved; [#1376](https://github.com/omegajs-dev/omega/issues/1376)). Only the target's own folder is moved: nothing reads the brand root's or another target's `config/icons/`. Every other legacy electron-manager shape is a by-hand step in the breaking-changes register.

**A publish refuses a shipped format it has no credential for, before it builds** ([#867](https://github.com/omegajs-dev/omega/issues/867)). `omega publish` (which CI runs too, as `npm run release:local`) opens with a `ship-keys` step: the brand's declaration says what ships, defaults included, @omega.js/config's format table says what each format needs, and anything empty stops the verb in a second instead of after a build. The wording is the extension publish's, to the letter (both read devkit's `ship-plan`): the key, the declaration that requires it (`platforms.linux.formats.snap`), and the ONE walk that collects it, `omega manage --service publishing`. What is OWED follows what the target really ships: every format is on by default, so a brand that never mentions the snap owes `SNAPCRAFT_STORE_CREDENTIALS` until `platforms.linux.formats.snap` is `false`, and the Windows set narrows to the `platforms.windows.signing.strategy` it signs with, `self-hosted` when none is written. A local `package` or `release` checks only the platform it builds: on Linux, with the snap on and no snap login, it fails first thing, naming `platforms.linux.formats.snap` and `SNAPCRAFT_STORE_CREDENTIALS`, while a mac or Windows one goes on. A plain build, a dev run and a test boot make no installer and never refuse. Every `asset` format rides the releases repo; the snap is the one desktop `store` format, named `brand.id`, and the manage walk's `publishing` service registers that name with the same credentials that publish, so desktop has no listing id to collect.

**The release verbs read the repo from CONFIG** ([#799](https://github.com/omegajs-dev/omega/issues/799), [#883](https://github.com/omegajs-dev/omega/issues/883)): `release` and `deploy` dispatch on the brand's SOURCE repo (`@omega.js/config`'s `sourceRepo`: `<brand.id>-omega` under `repo.owner`), and `finalize-release`, the deploy precheck's provisioning and the electron-builder publish block all address the brand's ONE public releases repo (`releasesRepo`: always `<brand.id>-releases` under that same owner, since `targets.desktop.releases.owner/repo` are retired and the `releases` block is the on/off switch alone). With releases off no repo is made and nothing is addressed. The precheck creates it public, with a first commit, through the ONE repo helper every OMEGA lane uses (`@omega.js/devkit/github-repo`'s `ensureRepo`). No git remote is read anywhere, so a target inside a brand monorepo stops targeting the repo it is nested in. The dispatched workflow is the one the scaffold wrote: `desktop-build.yml` at the brand root, `build.yml` standalone, named by the same `@omega.js/devkit/ci-workflows` helper web and the extension use. The `downloads:` mirror lane retired with it.

**`finalize-release` finds the release by LISTING, drafts included** ([#810](https://github.com/omegajs-dev/omega/issues/810)): a draft carries no tag ref, so `repos.getReleaseByTag` answers with PUBLISHED releases only and 404'd on the very draft electron-builder had just created. Every run then made another draft for the same version (two v0.0.1 drafts on the playground's releases repo), and a full run would have split its assets across two of them while the `--publish` flip found neither. Both call sites (the signed-Windows upload and the flip) now read through one `findRelease` helper that paginates `repos.listReleases` and matches `tag_name`: the newest draft wins, since that is the one this run's publish step created; a published release answers when no draft carries the tag; and only a tag with neither leaves the upload step creating the draft a partial-platform run needs. Uploading an asset whose name is already on the release deletes the old one first, with one line naming the replacement, so re-running a version never collides.

**The release workflow runs no tests** ([#802](https://github.com/omegajs-dev/omega/issues/802)): it is dispatch-only and builds, like web's and the extension's. The suites run on the developer's machine and the commit gate runs the battery at ship ([docs/shared/testing.md](../shared/testing.md)), so the Test job the workflow used to carry is gone: `build` needs `setup`, and `finalize`, the job that flips the draft release to published, needs `[setup, build, windows-sign]` and gates on `needs.build.result == 'success'` inside its `always()`.

## Dependency Resolution

- **Consumer code can `require()` any @omega.js/desktop dependency** — the bundler re-resolves every name @omega.js/desktop DECLARES from the framework's own installation (`@omega.js/devkit/bundle`'s framework-deps hook). Consumer projects do NOT need to `npm install firebase`, `fs-jetpack`, `@omega.js/client`, or any other @omega.js/desktop dep. If a dep doesn't resolve, the fix is in @omega.js/desktop's `package.json` or its bundle task — not the consumer's `package.json`.
- **The framework's copy wins ([#87](https://github.com/omegajs-dev/omega/issues/87)).** Every name @omega.js/desktop DECLARES is re-resolved from the framework root by `@omega.js/devkit/bundle`'s resolve hook, so a consumer that declares its own version of a framework dependency still bundles ONE copy (the framework's), the identical hook and guarantee @omega.js/web gives web consumers. npm nests a framework-private copy only when the consumer's declaration conflicts, so this picks the nested copy on a conflict and the shared hoisted copy otherwise. There is no per-dependency override today, so a consumer that genuinely needs its OWN copy of a framework-carried package should raise it upstream ([#87](https://github.com/omegajs-dev/omega/issues/87)) rather than pin and silently lose. Narrower than the webpack `resolve.modules` ordering it replaced ([#737](https://github.com/omegajs-dev/omega/issues/737)): a package the framework only carries TRANSITIVELY is no longer forced to the framework's copy, because the hook reads the declared set. @omega.js/extension is on the same hook since [#738](https://github.com/omegajs-dev/omega/issues/738); pinned by `test/build/bundle/framework-deps.test.js` in each.
- **@omega.js/client owns Firebase.** Consumer code NEVER imports Firebase directly (`require('firebase')` / `import('firebase/app')`). In renderers use `omega.auth` and `omega.firestore` on the renderer instance. In the main process, use `omega.auth` (the @omega.js/desktop bridge). Same rule on every OMEGA browser surface.
- **`omega.require(name)`** (main) resolves from @omega.js/desktop's module context at runtime. Use in gulp tasks or unbundled code (e.g. test fixtures). The bundle task's framework-deps hook handles the bundled case.
- **Hooks run outside the bundle, so they get the dependency nudge.** A consumer `hooks/**/*.js` file loads under plain node, where a framework dependency the target never declared resolves only by hoisting. Every verb's scaffold scans `hooks/` and prints one warning per such `import` or `require`, at file:line: declare it, or load the framework's copy with `desktop.require('<module>')` after `import desktop from '@omega.js/desktop'`, the build-time entry's twin of `omega.require`. Never an error, and a version the target declares itself wins. The one rule: [docs/shared/local-dev.md](../shared/local-dev.md#using-what-the-framework-depends-on).

## Development Workflow

- **🚫 NEVER use `npx omega ...` from the framework repo**: `npx omega` is for CONSUMER projects only (where the bin lives in `node_modules/.bin/`). From the framework repo, use `npm test`, `npm start`, etc. The `scripts` in `package.json` call `node bin/omega` directly. This applies to ALL four OMEGA frameworks (@omega.js/backend, UJM, @omega.js/extension, @omega.js/desktop).
- **🚫 NEVER run `npm start`** (consumer projects): it's the user's long-running dev process. Assume it's already running; if it isn't, **instruct the user to run it** rather than running it yourself (running it again kills theirs). To see output, **read the `logs/*.log` files** (`dev.log`, `runtime.log`, `test.log`), never tail/attach to the process. Running `npx omega test --target=<name>` is fine.
- **After editing files**, verify the gulp watcher recompiled successfully. Check for esbuild/sass errors in the console output. A change that breaks the build is not a completed change.
- **Live-test UI changes via CDP.** After code changes compile, use the `chrome-devtools-electron` MCP tools (screenshots, click, evaluate JS, console logs) to verify the change works in the running app. This is the primary way to confirm UI/renderer changes: type-checking and test suites verify code correctness, not feature correctness. See [docs/desktop/cdp-debugging.md](cdp-debugging.md) and [the router's upstreams](../mcp-router/index.md#bundled-upstreams).

## Supply-Chain Security

- **On a computer** every install a CLI command starts (`omega update`, the peer-dependency step of every verb's `ensureTarget()`) goes the one way of devkit's `safe-install.js`: npu where npu is found, else Socket Firewall (`sfw`), which blocks a package known to be harmful, else plain npm with one warning.
- **In CI** the workflows get the firewall from Socket's own GitHub Action (`SocketDev/action`, firewall mode, pinned) and run `sfw npm ci`. It downloads the binary with the job's token and caches it, so a hosted runner's shared anonymous API quota never fails the step ([#871](https://github.com/omegajs-dev/omega/issues/871)).
  - The template carries only the `{{ installFirewall }}` token; the composer renders the step, once, from devkit's one pinned constant ([#872](https://github.com/omegajs-dev/omega/issues/872)).
  - It renders a Windows shim beside it, because the windows legs of the build force `shell: cmd` and cmd cannot execute the extension-less `sfw` the action caches ([docs/shared/deploys.md](../shared/deploys.md)).
- An install **fails when `sfw` detects confirmed malware** in any package in the dependency tree; non-critical CVEs and quality warnings pass through.

## File Conventions

- **CommonJS** (`require()`) throughout. Node 24 runs ESM deps natively via `require()` — no need for dynamic `import()` unless a package is genuinely ESM-only. For ESM-only deps in bundled code, use a STATIC-specifier `await import('pkg')` — esbuild inlines the module into the consumer's bundle so packaged apps need nothing installed (e.g. `electron-store@11` in `lib/storage.js`). NEVER make a dep import unbundlable (a variable specifier, or an ignore comment): it leaves a runtime resolution that fails in packaged consumers (@omega.js/desktop is a devDependency — it never ships in the asar).
- **One Node version, the same as every other target.** Installs, verbs, tests and CI run on the config's `node.toolchain` ([docs/shared/config.md](../shared/config.md)). The packaged app runs on Electron's own copy of Node, which the build reads off the installed Electron ([build-system.md](build-system.md#syntax-floor--the-pinned-electron-answers-it)).
- One `module.exports = ...` per file.
- **Consumer hooks and integration files are ES modules** (`export default`, `import`, `import.meta.dirname`), read through devkit's `runConsumerHook` and `src/utils/load-consumer-file.js`; the framework's own source stays CommonJS, and so do the notarize hooks electron-builder loads.
- Logical operators at the **start** of continuation lines.
- Short-circuit early returns rather than nested ifs.
- Prefer **`fs-jetpack`** over `fs-extra`.
- **No backwards compatibility** unless explicitly requested — this is unreleased v1.
- **Lib structure — flat file vs directory split.** Default to flat `src/lib/<name>.js`. Split into a directory (`src/lib/<name>/{index,core,main,renderer,preload}.js`) ONLY when each Electron context has materially different logic. No lib is split today — `lib/sentry/` was the one, and it moved WHOLE into `@omega.js/monitoring` (#380) once the backend and the client needed the same policy. Don't split prophylactically.
- **Use `app.getAppPath()`, not `process.cwd()`, for runtime path resolution.** In a packaged app, `process.cwd()` is `/`. Use `require('./utils/app-root.js')()` — tries `app.getAppPath()` first, falls back to `process.cwd()` for tests/non-Electron contexts.
- **Zero-trust URL handling — `sanitizeURL` for `shell.openExternal` and friends.** Any dynamic URL passed to `shell.openExternal`, `BrowserWindow.loadURL`, `window.location.href =`, etc. MUST be gated through `require('./utils/sanitize-url.js')` first. Returns the URL unchanged when its protocol is `http:`/`https:`, and `''` for anything else (`javascript:`, `data:`, `file:`, `vbscript:`, `chrome:`, custom schemes), so it gates `http(s)` addresses only: the outside-link guard's `mailto:` hand-off below is the one address that goes out past it. Canonical pattern: `const safe = sanitizeURL(url); if (safe) shell.openExternal(safe);`. Hardcoded URLs constructed entirely from internal constants (e.g. the restart-manager feed URLs built from schema-validated config in `lib/restart-manager/install.js`) bypass — not attacker-controllable. See `src/utils/sanitize-url.js` and the `js:patterns/xss-escaping` skill.
- **An outside link never loads in an app window.** Every window `omega.windows.create()` makes carries the guard in `src/lib/_external-links.js`:
  - a `window.open` call or a `target="_blank"` link is always denied in the app;
  - a navigation away from the app's own files (a `file:` address under `<app root>/dist`, where the views load from) is stopped, while a reload or a move between views goes through;
  - a window that shows the brand's website moves on within the website. A link there to another site, and a redirect of the website's server to one, is stopped;
  - either way an `http`/`https` address that passes `sanitizeURL` opens in the system browser, a `mailto:` address goes to the mail app, and any other address opens nothing.
  - A raw `BrowserWindow` or `WebContentsView` a consumer makes gets no guard, since it may show web content on purpose.
- **`ELECTRON_RUN_AS_NODE` is stripped at the CLI boundary.** When set, Electron silently runs as plain Node: `app` is undefined, no BrowserWindow. The variable leaks from common parent processes (VS Code's Claude Code extension runs as a `node.mojom.NodeService` utility process with the var set). `src/cli-run.js` (the bin body every `bin/omega` invocation and every cross-framework dispatch runs) and `src/gulp/main.js` both `delete process.env.ELECTRON_RUN_AS_NODE` at the top.

## Doc-update parity

Whenever you make a behavioral change (new command, new flag, new pattern, removed feature), update:

1. **`README.md`** — user-facing summary
2. **`docs/desktop/index.md`** (this file) — architecture overview, one paragraph or cross-link
3. **`docs/desktop/<topic>.md`** — the meat. If a topic doesn't have a doc yet, create one.
4. **`CHANGELOG.md`** — if the project keeps one

Don't ship behavioral changes with stale docs. Validate first, then document — write docs that describe shipped reality, not intentions.

**The four framework guides are structurally MIRRORED.** [docs/web/index.md](../web/index.md), [docs/backend/index.md](../backend/index.md), [docs/desktop/index.md](../desktop/index.md), and [docs/extension/index.md](../extension/index.md) keep the same section skeleton in the same order. Never add, rename, or reorder a section in one without making the SAME change in the others in the same pass.

## Documentation

API references for each subsystem live in `docs/desktop/`, beside this guide. **Whenever you make a behavioral change, update both this overview AND the relevant `docs/desktop/*.md` deep reference.** Treat docs as a first-class deliverable, not an afterthought.

- [docs/desktop/boot-sequence.md](boot-sequence.md): full `omega.initialize()` ordered list + rationale
- [docs/desktop/lib-modules.md](lib-modules.md) — lib initialization contract, adding a new lib, flat-vs-split convention
- [docs/desktop/storage.md](storage.md) — main + renderer storage, dot-notation, change broadcasts
- [docs/desktop/ipc.md](ipc.md) — typed channel bus
- [docs/desktop/windows.md](windows.md) — named windows, bounds persistence, hide-on-close, inset titlebar
- [docs/desktop/tray.md](tray.md) — file-based tray
- [docs/desktop/menu.md](menu.md) — file-based application menu
- [docs/desktop/context-menu.md](context-menu.md) — file-based right-click menus
- [docs/desktop/startup.md](startup.md) — launch modes, zero-bounce production
- [docs/desktop/app-state.md](app-state.md) — launch flags, crash sentinel
- [docs/desktop/deep-link.md](deep-link.md): how a link gets into the app on each system, the main window, the link types, the single-instance lock; the API is [docs/client/deep-link.md](../client/deep-link.md)
- [docs/desktop/auth.md](auth.md): `omega.auth`, Firebase auth state sync across main + renderers, session persistence (safeStorage vault), the renderer @omega.js/client auth cycle (`data-omega-bind` bindings live in every renderer) + the account main reads and its windows keep current
- [docs/desktop/dev-palette.md](dev-palette.md): the DEV panel of a development app: who is signed in, switching the account, a brand's own sections
- [docs/desktop/auto-updater.md](auto-updater.md) — startup + periodic checks, 30-day pending-update gate, idle-aware install
- [docs/desktop/analytics.md](analytics.md) — GA4 Measurement Protocol, cross-platform `uuidv5` identity
- [docs/desktop/push.md](push.md): `omega.push.send()`, notifications to a phone app: who can send, a message's fields, the answers
- [docs/desktop/context.md](context.md) — runtime context block (geolocation, client, session, app)
- [docs/desktop/usage.md](usage.md) — opens / hoursTotal / hoursThisSession; clean-exit accumulation
- [docs/desktop/remote-config.md](remote-config.md) — "hot config" fetched from brand site
- [docs/desktop/remote-scripts.md](remote-scripts.md) — emergency remote code execution (opt-in, https-only), content-hash dedup
- [docs/desktop/restart-manager.md](restart-manager.md) — the external guardian app: HTTP protocol v1 (SSOT), silent install, self-updates via its own @omega.js/desktop autoUpdater, threat model
- [docs/desktop/config-schema.md](config-schema.md) — canonical schema + validator
- [docs/desktop/sentry.md](sentry.md) — the desktop half of `@omega.js/monitoring`, auto auth attribution
- [docs/desktop/templating.md](templating.md) — `{{ }}` token replacement, page vars, HTML pipeline
- [docs/desktop/logging.md](logging.md) — runtime logger (main + preload + renderer → one `runtime.log`)
- [docs/desktop/themes.md](themes.md): vendored classy + bootstrap themes, per-page CSS bundles, system-aware appearance (`omega.theme`)
- [docs/desktop/tooltips.md](tooltips.md) — Bootstrap JS ships in @omega.js/desktop (prebuilt bundle, Popper inlined): zero-setup auto-initialized tooltips, `window.bootstrap` namespace
- [docs/desktop/css.md](css.md) — SCSS architecture: main entry, theme `@use` config, per-window bundles, Bootstrap-first
- [docs/desktop/hooks.md](hooks.md): lifecycle hooks (build/pre, build/post, release/pre, release/post, notarize/post, deploy/pre)
- [docs/shared/icons.md](icons.md) — convention-only icon resolution (`global/` + per-platform), retina derivation, macOS Template magic
- [docs/desktop/fontawesome.md](fontawesome.md): Font Awesome Free served from the npm dep (icon semantics shared with web via @omega.js/client's icon-core): `<i class="fa-solid fa-*">` auto-render, `omega.desktop.fontawesome.get`
- [docs/desktop/verts.md](verts.md) — `[data-omega-vert]` auto-bind to @omega.js/client's verts module (live via MutationObserver): house/company lane ONLY (type pinned 'house' — no AdSense in desktop surfaces)
- [docs/desktop/installer-options.md](installer-options.md) — per-target installer config, defaults table
- [docs/desktop/signing.md](signing.md) — code signing for macOS + Windows
- [docs/desktop/releasing.md](releasing.md) — end-to-end release walkthrough
- [docs/desktop/runner.md](runner.md): Windows EV-token signing runner. The listener runs with a private HOME (`%LOCALAPPDATA%\omega-runner\home`, holding a real `.gitconfig`), written at install and healed by `start`/`restart`, so a job's `actions/checkout` never copies the box's symlinked `~/.gitconfig` into a junction it cannot read ([#807](https://github.com/omegajs-dev/omega/issues/807)). The same install writes the box's JOB GUARD ([#875](https://github.com/omegajs-dev/omega/issues/875)): a job-started hook beside the runner, pointed at through each registration's `ACTIONS_RUNNER_HOOK_JOB_STARTED`, that fails any job whose event is not a dispatch or whose repository or actor is not on the box's own allow lists. `start` is the one command a box operator runs ([#937](https://github.com/omegajs-dev/omega/issues/937)): it installs a bare box, refreshes a stale actions/runner download in place, and registers any admin org the box does not serve yet before bringing every org online
- [docs/desktop/test-framework.md](test-framework.md) — writing tests, running them, layers
- [docs/desktop/test-boot-layer.md](test-boot-layer.md) — the `boot` test layer: consumer end-to-end smoke + @omega.js/desktop's framework self-test from the repo via the bundled fixture (`src/test/fixtures/consumer-app/`) + `OMEGA_TEST_BOOT_PROJECT` (@omega.js/desktop's analog of @omega.js/backend/BXM/UJM `*_TEST_BOOT_PROJECT`)
- [docs/desktop/build-system.md](build-system.md) — gulp, esbuild, electron-builder pipeline
- [docs/desktop/environment-detection.md](environment-detection.md) — `isDevelopment`/`isTesting`/`getApiUrl` etc., adding new helpers
- [docs/desktop/common-mistakes.md](common-mistakes.md) — the canonical "don't do this" list
- [docs/desktop/audit.md](audit.md) — full-audit check catalog (U-xx universal / DSK-xx / F-xx IDs with severity + scope), protocol + fix loop
- [docs/desktop/cdp-debugging.md](cdp-debugging.md) — Claude ↔ Electron via CDP: the `mgr cdp` toolkit (status/eval/shot/capture/theme/relaunch/quit), `OMEGA_CDP_PORT`, MCP setup

`PROGRESS.md` tracks pass-by-pass progress and decisions.
