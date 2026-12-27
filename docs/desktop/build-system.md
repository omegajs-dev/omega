# Build System

@omega.js/desktop's pipeline: **prepare-package** (framework only) → **gulp** (consumer) → **esbuild** (3 bundles) → **electron-builder** (packaging) → **strategy-pluggable signing**.

## prepare-package (framework-side)

Copies @omega.js/desktop's `src/` → `dist/` so consumers `require('@omega.js/desktop/main')` from the built output. Configured in @omega.js/desktop's `package.json`:

```jsonc
"preparePackage": {
  "input":  "./src",
  "output": "./dist",
  "type":   "copy",
  "replace": {},
  "hooks":   {}
}
```

Run with `npm start` (watch) or `npm run prepare` (one-shot).

## Gulp (consumer-side)

Auto-loads tasks from `<@omega.js/desktop>/dist/gulp/tasks/*.js` via `<@omega.js/desktop>/dist/gulp/main.js`. Consumer's `package.json` points there:

```jsonc
"scripts": {
  "gulp": "gulp --cwd ./ --gulpfile ./node_modules/@omega.js/desktop/dist/gulp/main.js"
}
```

### Tasks

| Task | Status | Description |
|---|---|---|
| `defaults` | real | Copy `<@omega.js/desktop>/dist/defaults/*` into the consumer (skips existing files) |
| `distribute` | real | Stage consumer `src/` + @omega.js/desktop `dist/` into `.desktop-build/` |
| `bundle` | real | Three parallel bundles — main / preload / renderer, through @omega.js/devkit's `bundle()` wrapper. Named `webpack` until [#737](https://github.com/omegajs-dev/omega/issues/737) |
| `sass` | real | SCSS → `dist/assets/css/*` |
| `html` | real | `src/views/**/index.html` → `dist/views/*`, and in a development build the [DEV panel](dev-palette.md)'s page |
| `build-config` | real | Materialize `dist/electron-builder.yml` from source + mode-dependent injections (`LSUIElement` for hidden mode) |
| `package` | real | Run `electron-builder build --config dist/electron-builder.yml` (full DMG/zip/universal-mac, NSIS-win, deb+AppImage-linux) |
| `package-quick` | real | Quick-package for host platform/arch only — `--dir` mode, no DMG/zip/universal/notarize. ~30s vs ~3min for full `package`. Output: `release/<platform>-<arch>/<ProductName>.app` (or `.exe`-folder/linux-unpacked) — directly launchable. Used for smoke-testing packaged-mode behavior locally. `--quick` trims the electron-builder phase and NOTHING else: the build ahead of it is full and cold (#737). |
| `release` | real | `electron-builder build --publish always` |
| `audit` | real | Check what the config read cannot know, since `build.getConfig()` already refused a bad config ([config-schema.md](config-schema.md)): the icon + entrypoints exist; in publish mode with releases on also requires an ADDRESSABLE releases repo (`repo.owner` + `brand.id`). Throws with a numbered list of every problem found |
| `serve` | real | Spawns `electron .` against the build output, websocket on `OMEGA_LIVERELOAD_PORT` |

### Composition

```js
// `build` produces bundles only (dist/main.bundle.js, etc.) — no installer.
exports.build = series(
  exports['hook:build:pre'],
  exports.defaults,
  exports.distribute,
  parallel(exports.sass, exports.bundle, exports.html),
  exports.audit,
  exports['build-config'],
  exports['hook:build:post'],
);

// `packageBuild` = build + electron-builder (full DMG/zip/universal). Slow (~3min on mac).
exports.packageBuild = series(exports.build, exports.package);

// `packageQuick` = build + electron-builder --dir for host platform/arch only.
// Fast (~20-30s) — smoke-testing only.
exports.packageQuick = series(exports.build, exports['package-quick']);

// `publish` = build + sign + notarize + GH Release upload (to the brand's ONE
// public releases repo, under versionless names).
exports.publish = series(
  exports.build,
  exports['hook:release:pre'],
  exports.release,
  exports['hook:release:post'],
);

exports.default = series(exports.build, exports.serve);
```

## esbuild — three bundles

All bundled in production for source protection. `app.asar` alone is not obfuscation (anyone can `npx asar extract` it) — minification and name mangling are what protect framework + app source.

Every bundle goes through @omega.js/devkit's ONE `bundle()` wrapper ([docs/devkit/index.md](../devkit/index.md)), which composes the shared parts: the framework-deps resolve hook (#87), the production `@dev-only` strip (#18), minify by mode with a source map in every mode, and one timing line per build. `src/gulp/tasks/bundle.js` holds only what is desktop's own.

| Bundle | Entry | Output | Platform / format | Externals |
|---|---|---|---|---|
| `main` | `src/main.js` | `dist/main.bundle.js` | `node` / `cjs` | electron + node builtins + native modules from consumer's `package.json` |
| `preload` | `src/preload.js` | `dist/preload.bundle.js` | `node` / `cjs` | electron — `platform: 'node'` already leaves every built-in external, same as main, so electron is the only name worth stating |
| `renderer` | `src/assets/js/components/<view>/index.js` | `dist/assets/js/components/<view>.bundle.js` | `browser` / `iife` | none — Node built-ins resolve to an empty module (see below) |

- A development build makes a fourth, `dist/assets/js/components/dev-palette.bundle.js`, built as `renderer` is: the [DEV panel](dev-palette.md)'s page, with the brand's `src/integrations/dev-palette/index.js` in front.

### Syntax floor — the pinned Electron answers it

webpack encoded the runtime as `target: 'electron-main' | 'electron-preload' | 'web'`. esbuild splits it into `platform` (above) and `target` (the syntax floor), and the floor is READ from the Electron binary the consumer pinned: [src/utils/electron-targets.js](../../packages/desktop/src/utils/electron-targets.js) runs it once per build with `ELECTRON_RUN_AS_NODE` (no window, no focus) and takes `process.versions.node` → `node<version>` for main/preload and `process.versions.chrome` → `chrome<major>` for the renderer. The binary is resolved from the FRAMEWORK's module context — the same lookup `build-config` pins `electronVersion` with, so the bundles compile for the Electron that will actually run them. A binary that can't be run (a CI job with `ELECTRON_SKIP_BINARY_DOWNLOAD`) warns and drops the floor; it never invents a version. The config's `node.toolchain` plays no part here: it is the Node the build itself runs on.

### Node built-ins in the renderer

The renderer runs with `contextIsolation: true` — a browser-like environment with no Node globals — but libraries bundled through @omega.js/client still IMPORT `fs`, `path`, `crypto` and friends on code paths their browser builds never take. webpack answered with `resolve.fallback: { fs: false, … }`; esbuild has no such option, so the same list is a resolve hook onto one empty CommonJS module (`RENDERER_EMPTY_MODULES` in the task). `electron` is on the list too: a renderer that reached the real module would be a security hole, not a missing polyfill.

### OMEGA_BUILD_JSON: a define for Node, one file for the browser

The wrapper is the ONE shape every OMEGA browser surface carries, `{ config, package, mode, license, builtAt }` ([#894](https://github.com/omegajs-dev/omega/issues/894)), with `mode` the same three keys everywhere (`{ environment, build, publish }`; desktop's own `server` verdict stays inside `build.getMode()`). Two blobs come out of one composition, off one set of build facts:

- `composeBuildJson()` → main and preload, as an esbuild `define` (the bare identifier becomes the literal at compile time) plus a `banner` that assigns it to `globalThis`. Its `config` is `mainConfig(resolved)` from `@omega.js/config`, what the main process of a packaged app boots from: a page's sections and its own. Anyone can unpack an app, so what only the build needs stays out ([config.md](../shared/config.md#the-browser-subset-one-client-flag-one-omega_build_json-one-buildjs-894-743)). `process.env.NODE_ENV` is defined the same way: webpack derived it from its `mode`, esbuild has no modes, so the build states it.
- `composeClientBuildJson()` → the renderer, written ONCE as `dist/build.js` through `@omega.js/devkit/build-json` ([#743](https://github.com/omegajs-dev/omega/issues/743)). Its `config` is `clientConfig(resolved)` from `@omega.js/config`, the browser-safe subset every OMEGA browser surface carries: a renderer is readable from DevTools, so the GCP account facts, the signing certificates and the account admins stay out of it. The page template loads the file with `<script src="../../build.js">` as the view's FIRST script, ahead of the view bundle (`dist/views/<view>/` → `dist/`, resolved inside a packaged asar exactly as the bundle tag beside it is), and the renderer bundle carries no define and no banner of its own.

The build facts ride on both: `runtime: 'electron'` ([#896](https://github.com/omegajs-dev/omega/issues/896), the fact @omega.js/client cannot sniff from inside a renderer), `environment`, `version`, `buildTime`, `target`, `backend` (whether the brand declares a backend target), and the resolved `dev` map on non-production builds.

Pinned by `test/build/bundle/build-json-bake.test.js`.

## electron-builder

@omega.js/desktop **generates** `dist/electron-builder.yml` from `config/omega.json5` + @omega.js/desktop defaults — the consumer never ships an `electron-builder.yml`. `gulp/build-config` does the materialization, applying:

- App metadata: `appId`, `productName`, `copyright` (with `{YEAR}` token expansion to the current year)
- App-level cross-platform fields: `category` mapping, `languages`, `darkModeSupport`
- Per-target (per-platform) installer config from `targets.{mac,win,linux}`:
  - **mac**: arch (default `universal`), MAS stubs (not implemented)
  - **win**: arch (default `x64`+`ia32`), NSIS oneClick + shortcuts
  - **linux**: arch, optional snap publishing
- Target lists derived from the `platforms` declaration and versionless `artifactName` templates from `@omega.js/config`'s `platforms.js`: the ONE format table the website's direct-download URLs read too, so `/releases/latest/download/<asset>` never changes. The asset table + the whole release contract: [releasing.md](releasing.md#versionless-assets-and-direct-download-links)
- Mode-dependent injections like `mac.extendInfo.LSUIElement: true` when `startup.mode === 'hidden'` (zero-bounce production launches — see [startup.md](startup.md))
- `electronVersion` pinned from the INSTALLED electron (resolved via the framework's module context — electron-builder refuses semver ranges and can't see a workspace-hoisted electron from the target dir)
- Generated entitlements + resolved icons + materialized publish + afterSign hook.
  - The publish block is CONFIG-ONLY and fully derived ([#883](https://github.com/omegajs-dev/omega/issues/883)): `<brand.id>-releases` under `repo.owner`, through @omega.js/config's `releasesRepo`. No git-remote discovery and no typed repo name, since a brand-monorepo target's remote is the repo it is nested in.
  - The key is always written. It is `publish: null`, electron-builder's own word for "publish nowhere", with [releases off](releasing.md#with-releases-off), and also with releases on and no address (a real publish still refuses in the audit). With the key missing, electron-builder guesses a repo from the token and the git remote.
  - With `publish: null` the built app holds no update feed file.
- `protocols`, the link types of every package, always written: the app's own `brand.id` first, then each one the brand adds ([installer-options.md](installer-options.md#file-associations--custom-protocols-uncommon))
- Optional passthrough: `fileAssociations`
- The `files` list: everything under the target root except source maps, `.env` files, the target's `config/` (on a runner the certificate and the notarization key lie in `config/certs/`), `logs/`, and the scratch and state dirs `.omega/`, `.claude/`, `.temp/`, `.cache/`, `.gh-runners/` and `test/` ([#866](https://github.com/omegajs-dev/omega/issues/866): the boot runner stages `.omega/test-app` with symlinks into the target, and the packager followed them). `src/` ships, because the runtime reads `src/integrations/*` from the app root; `release/` is excluded by electron-builder itself
  - Nothing of the [DEV panel](dev-palette.md) ships either: the brand's own sections (`src/integrations/dev-palette/`), and the page and script a development build left in `dist/`. Nor does `dist/electron-builder.yml`, which only the packager reads.

The full per-target reference (every config knob, default value, and what it produces in YAML) lives in **[installer-options.md](installer-options.md)**.

`gulp/package` and `gulp/package-quick` both point electron-builder at the generated `dist/electron-builder.yml`. Consumer overrides via `config.electronBuilder.*` are merged on top of the generated config — see [installer-options.md § Raw `electronBuilder` overrides](installer-options.md#raw-electronbuilder-overrides-escape-hatch) for the escape hatch.

## Build modes

Environment variables (set in-process by the `omega build` / `omega package` / `omega publish` verbs — the consumer's npm scripts are thin `npx omega` aliases):

| Var | Effect |
|---|---|
| `OMEGA_BUILD_MODE=true` | Production bundles (minified, name-mangled, `@dev-only` blocks stripped; source maps beside them in `dist`, as in every mode, and never packaged) |
| `OMEGA_BUILD_OUTPUT=<path>` | The boot-test seam: redirect the gulp BUILD output away from `<project>/dist` (absolute, or relative to the project root). Resolved by [src/utils/dist-root.js](../../packages/desktop/src/utils/dist-root.js), which every build task's output path goes through — but `omega clean` and the generated `electron-builder.yml` stay project-relative, so this is NOT a general relocation switch; packaging under it is unsupported. Used by the boot-test runner so a test build never collides with the `npm start` watcher's `dist/` ([test-boot-layer.md](test-boot-layer.md#isolated-build-output)) |
| `OMEGA_IS_PUBLISH=true` | The run is a publish: with releases on the audit wants an addressable releases repo, and `mode.publish` is baked true. The gulp task decides the upload: `publish` runs electron-builder with `--publish always`; with releases off the flag stays set and `packageBuild` uploads nothing |
| `OMEGA_IS_SERVER=true` | Running in CI |

## Windows code signing

Strategy-pluggable via `platforms.windows.signing.strategy` in `config/omega.json5`:

| Strategy | Where signing runs | When to use |
|---|---|---|
| `self-hosted` | Self-hosted GH Actions runner with USB EV token plugged in | Default for @omega.js/desktop v1 — physical EV token desktop |
| `cloud` | `windows-latest` runner shells out to a cloud signing CLI (Azure Trusted Signing / SSL.com / DigiCert KeyLocker) | Future migration target |
| `local` | Developer's Windows machine after CI uploads unsigned artifact | Fallback when no runner is available |

The `gulp/build-config` task and `electron-builder.yml`'s `win.sign` hook both honor `platforms.windows.signing.strategy` so the same code path drives all three. The strategy and cloud provider sets are declared once, in @omega.js/config's `windows-signing.js`. No cloud provider signer ships yet: `sign-windows` refuses `cloud`, naming the configured provider.

## GitHub Actions

`.github/workflows/build.yml` (in `src/defaults/`) runs a 3-OS matrix: macOS / Linux / Windows. Windows job uploads unsigned; a separate `windows-sign` job runs on the strategy-appropriate runner and attaches signed artifacts to the release. With releases off the run keeps the installers itself ([releasing.md](releasing.md#with-releases-off)).

Env vars set globally:

```yaml
NODE_VERSION:  '24'   # the config's node.toolchain
OMEGA_BUILD_MODE: 'true'
OMEGA_IS_PUBLISH: 'true'
OMEGA_IS_SERVER:  'true'
GH_TOKEN:      ${{ secrets.GITHUB_TOKEN }}
```

Concurrency group: `${{ github.ref }}` with `cancel-in-progress`.
