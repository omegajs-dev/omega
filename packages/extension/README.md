<p align="center">
  <a href="https://itwcreativeworks.com">
    <img src="https://cdn.itwcreativeworks.com/assets/itw-creative-works/images/logo/itw-creative-works-brandmark-black-x.svg" width="100px">
  </a>
</p>

<p align="center">
  <img src="https://img.shields.io/npm/v/@omega.js/extension.svg">
  <img src="https://img.shields.io/npm/dm/@omega.js/extension.svg">
  <img src="https://img.shields.io/node/v/@omega.js/extension.svg">
  <img src="https://img.shields.io/npm/l/@omega.js/extension.svg">
  <br>
  <br>
  <a href="https://itwcreativeworks.com">Site</a> | <a href="https://www.npmjs.com/package/@omega.js/extension">NPM Module</a> | <a href="https://github.com/omegajs-dev/omega">Omega Monorepo</a>
  <br>
  <br>
  <strong>OMEGA Extension</strong> is a framework for building modern cross-browser extensions. One-line bootstrap per context, component-based architecture, multi-browser build pipeline, cross-context auth, config-driven auto-translation, and a four-layer test framework.
</p>

## 🦄 Features

- **Build for any browser**: Chrome, Firefox, Edge, Opera, Brave
- **Component architecture**: seven contexts (background / popup / options / sidepanel / content / pages / offscreen) each with view + styles + script
- **One ready-made `omega` per context**: `import omega from '@omega.js/extension/popup'; omega.initialize();`, with the cross-browser API wrapper, the logger and the messenger on every context, and `@omega.js/client` on the four page contexts
- **Cross-context auth sync**: sign-in in one tab is reflected in all open contexts (no `chrome.storage` needed)
- **The DEV tab**: in development each page of your extension has a yellow DEV tab: see who is signed in and on which plan, switch to a test account on your local website, and add tools of your own. A production build holds none of it. See [docs/extension/index.md](../../docs/extension/index.md#the-dev-tab)
- **Vert (ad) units with zero JS**: drop `<div data-omega-vert></div>` into a popup/options/sidepanel/page view — auto-bound to the shared OMEGA verts module (house/company inventory only, no AdSense). See [docs/extension/verts.md](../../docs/extension/verts.md)
- **Affiliate redirects**: a visit to a partner site (Amazon, Rakuten, NordVPN, …) redirects once per 24h to an affiliate URL — default-on, `?affiliatizerStatus=block` to stop it. The partner map is a fixed framework constant carrying the framework author's referral codes, not per-brand config. See [docs/extension/affiliatizer.md](../../docs/extension/affiliatizer.md)
- **Auto-translation** to the languages in `translation.languages` (omega.json5) on every build — only missing keys hit the provider
- **Four-layer test framework**: build / background / view / boot — real Chromium, real MV3 service worker, real consumer extensions
- **Multi-browser packaging + auto-publish** to Chrome / Firefox / Edge stores from one command
- **Theme system**: Bootstrap 5 + Classy (custom design system), or roll your own
- **SCSS load paths**: `@use 'omega-extension'` / `@use 'theme'` Just Work — no relative-path hell

## 🚀 Getting started

1. `npm i @omega.js/extension` in your project (or start from an empty directory — the first verb scaffolds everything).
2. Set up + run:
   ```bash
   npm install
   npm start
   ```
3. Open Chrome and navigate to `chrome://extensions`.
4. Enable **Developer mode**.
5. Click **Load unpacked** and select the `packaged/chrome/raw` folder in your project.
6. Your extension is loaded and live-reloads on source changes.

## 📦 Sync with the template

Every verb (`npm start`, `npx omega build`, `npx omega test`, `npx omega deploy`) refreshes the framework defaults first. Files you've edited are preserved; only missing or framework-owned files update.

## 🧪 Testing

@omega.js/extension runs its suites on the kit's test runner (`workkit test`), each file in its own process. Write tests under `test/<layer>/*.test.js` (the folder names the layer: `build`, `background`, `view`, `boot`) and run with:

```bash
npx omega test                   # YOUR project's tests only (docs/shared/testing.md)
npx omega test test/build        # one folder, a file or a quoted glob, read from the folder you run it in
npx omega test --scope=framework # the framework's own shipped suites, against this target
npx omega test --scope=all       # both, yours first
npx omega test --filter=storage  # only the cases whose name holds the text
npx omega test --extended        # also run extended suites against REAL external services (Firebase, etc.)
```

Tests run against the **real** harness: a real MV3 service worker, a real Chromium tab, the real packaged extension. **Never mock** (`chrome`, `omega`, contexts are all real); only pure, I/O-free functions are called directly. A normal run never calls a real external service: the case gives its answer, or skips. `--extended` (or the shared, unprefixed `TEST_EXTENDED_MODE=true` env var) calls the real one ([Allowed stand-ins](../../docs/shared/testing.md#allowed-stand-ins)).

All CLI output also lands in `logs/` (ANSI-stripped, truncated each run) — `test.log` from `npx omega test`, `dev.log` from `npm start`, `build.log` from `npm run build`. Details: [docs/extension/logging.md](../../docs/extension/logging.md).

A suite registers its cases with `describe` and `test` from the door `@omega.js/extension/test` and checks with Node's own `node:assert/strict`:

```js
// test/build/manifest.test.js
const assert = require('node:assert/strict');
const build = require('@omega.js/extension/build');
const { describe, test } = require('@omega.js/extension/test');

describe('manifest', () => {
  test('is valid MV3', () => {
    const m = build.getManifest();
    assert.strictEqual(m.manifest_version, 3);
    assert.ok(m.permissions.includes('storage'));
  });
});
```

A case that must run inside Chrome is listed through `inApp(layer, [options], fn)` from the same door.

Full guide: [docs/extension/test-framework.md](../../docs/extension/test-framework.md). End-to-end "did my packaged extension actually boot in Chrome?" tests: [docs/extension/test-boot-layer.md](../../docs/extension/test-boot-layer.md).

## 🌐 Auto-translation

When you run `npm run build`, @omega.js/extension auto-translates `config/messages.json` to the languages set in `translation.languages` (omega.json5), via the shared devkit translation engine (Claude CLI by default). Translation is off until `translation.languages` is set.

Only missing translations are generated — existing translations live in the committed `translations/` cache and are preserved. Full guide: [docs/extension/translations.md](../../docs/extension/translations.md).

## 🎨 Design tokens (C4)

The cross-target `--omega-*` token contract (defined once in
`@omega.js/web`'s `core/css/tokens/_index.scss`) is vendored into
`dist/assets/css/tokens/` at prepare (package.json `omega.vendorAssets`)
and emitted by the `omega-extension` entry BEFORE the theme — theme rules
override at equal specificity, and component scss can read
`var(--omega-*)` directly. First consumer: `body { accent-color:
var(--omega-accent) }`. The full component migration onto tokens lands
with the C3/D10 skin.

## 🌎 Publishing your extension

### Manual upload

```bash
npx omega build      # `npm run build` is the same pipeline — the script is a thin alias of the verb
```

Upload the `.zip` files under `packaged/<browser>/` to each browser's extension store.

> Firefox needs an add-on id. Declare none and the build derives one from your brand (`extension@<your brand host>`); declare `browser_specific_settings.gecko.id` in `src/manifest.json` before your first publish, because the id has to stay the same for every release. The firefox artifact also gets its own translation of the chrome-only side panel keys (`side_panel` → `sidebar_action`), so the panel actually works.

### Automatic publishing

```bash
OMEGA_IS_PUBLISH=true npm run build
```

- Each store's own listing ID is public, so it lives in `config/omega.json5` beside that listing's url.
- Chrome also needs your publisher ID, which is public too: find it under Publisher > Settings in the [Developer Dashboard](https://chrome.google.com/webstore/devconsole).

```json5
targets: {
  extension: {
    type: 'extension',
    listings: {
      chrome:  { id: '...', publisher: '...' },
      firefox: { id: 'extension@yourbrand.com' },
      edge:    { id: '...' },
    },
  },
},
```

Add the store API credentials to the `.env` of your company, for every brand of it, or to the brand's own:

```bash
# Chrome Web Store
CHROME_CLIENT_ID="..."
CHROME_CLIENT_SECRET="..."
CHROME_REFRESH_TOKEN="..."

# Firefox Add-ons
FIREFOX_API_KEY="..."
FIREFOX_API_SECRET="..."

# Microsoft Edge Add-ons
EDGE_CLIENT_ID="..."
EDGE_API_KEY="..."
```

Only stores with configured credentials get published to. Full guide: [docs/extension/publishing.md](../../docs/extension/publishing.md).

## 🔐 Authentication

@omega.js/extension provides built-in cross-context authentication that syncs across all extension contexts (popup, options, sidepanel, pages, background) without using `chrome.storage`.

**Background's `omega.auth` is the source of truth.** Auth syncs over `omega.messenger`: sign-in / sign-out events propagate across all open contexts, and new contexts handshake with background on load, pushing their account document so background's `omega.auth.user` is the same `User`.

### Setup

1. Set `brand.url` in `config/omega.json5`: a sign-in opens that website, the local one in development, and the extension signs in once the person has pressed "Allow" there. It takes only the answer of a sign-in it started itself
2. Add `tabs` permission to `src/manifest.json`

### Auth button classes

Add these CSS classes to HTML elements for declarative auth UI:

| Class | Action |
|---|---|
| `.omega-signin` | Runs `omega.auth.signIn()`: opens your website's `/signin` in a new tab, and signs every context in once its answer is back |
| `.omega-signout` | Asks, then runs `omega.auth.signOut()`: signs every context out |
| `.omega-account` | Opens `/account` page on your website |

```html
<button class="btn omega-signin" data-omega-bind="@show !auth.user.authenticated">Sign In</button>

<div data-omega-bind="@show auth.user.authenticated" hidden>
  <img data-omega-bind="@attr src auth.user.profile.photoURL">
  <span data-omega-bind="@text auth.user.profile.displayName">User</span>
  <button class="omega-account">Account</button>
  <button class="omega-signout">Sign Out</button>
</div>
```

Full guide: [docs/extension/auth.md](../../docs/extension/auth.md).

## 🔒 Supply-chain security

Every install a CLI command starts (`omega update`, the peer-dependency step every verb runs) goes through npu where it is found, else through [Socket Firewall](https://socket.dev/) (`sfw`), which blocks a package known to be harmful, else through plain npm with one warning. Consumer CI workflows (`publish.yml` default) get the firewall from Socket's own pinned GitHub Action (`SocketDev/action`, firewall mode) and run `sfw npm ci`.

## 📚 Documentation

In-depth docs for every subsystem live in [docs/extension/](../../docs/extension); the architecture overview is the framework guide, `docs/extension/index.md` in the omega monorepo.

## 🧰 Sister projects

- [@omega.js/desktop](../desktop/): same patterns, but for Electron desktop apps
- [@omega.js/web](../web/): the Eleventy web framework
- [@omega.js/backend](../backend/): the Firebase Functions backend framework

## 📜 License

[Elastic License 2.0](LICENSE). The source is free to use and modify; a license key unlocks payments in production deploys and removes the attribution (local dev and test payments are always free); and you may not offer `@omega.js/extension` to third parties as a hosted or managed service.
