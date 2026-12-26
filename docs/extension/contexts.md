# Contexts: one `omega` per context

Each extension context's module exports ONE ready-made instance, `omega`. The consumer entry imports it and calls `initialize()`; it never writes `new`. The class is exported by name (`Omega`) for tests only.

## Import paths

| Context | Import | Source |
|---|---|---|
| Build-time (Node) | `require('@omega.js/extension/build')` | [src/build.js](../../packages/extension/src/build.js) |
| Background SW | `import omega from '@omega.js/extension/background'` | [src/background.js](../../packages/extension/src/background.js) |
| Popup | `import omega from '@omega.js/extension/popup'` | [src/popup.js](../../packages/extension/src/popup.js) |
| Options | `import omega from '@omega.js/extension/options'` | [src/options.js](../../packages/extension/src/options.js) |
| Sidepanel | `import omega from '@omega.js/extension/sidepanel'` | [src/sidepanel.js](../../packages/extension/src/sidepanel.js) |
| Pages (custom) | `import omega from '@omega.js/extension/page'` | [src/page.js](../../packages/extension/src/page.js) |
| Content script | `import omega from '@omega.js/extension/content'` | [src/content.js](../../packages/extension/src/content.js) |
| Offscreen | `import omega from '@omega.js/extension/offscreen'` | [src/offscreen.js](../../packages/extension/src/offscreen.js) |

## The consumer entry

Every consumer-side context entry is the same shape:

```js
// src/assets/js/components/popup/index.js
import omega from '@omega.js/extension/popup';

omega.initialize();

// omega now carries:
//   omega.context     'popup'
//   omega.extension   cross-browser chrome.*/browser.* API wrapper (see docs/extension/extension.md)
//   omega.logger      createLogger('popup'); prints [@omega.js/extension:popup] (no timestamp: devtools stamps runtime lines)
//   omega.messenger   the one lane between contexts: send({ destination, command, payload }), onMessage(handler), holdUntil(promise)
//   omega.config      the OMEGA_BUILD_JSON.config snapshot
//   omega.version     the manifest version
//   omega.getApiUrl() / getEnvironment() / isDevelopment() / isProduction() / isTesting()
```

`initialize()` returns the instance, and `omega.ready` is the same promise, so a module that did not call `initialize()` can still `await omega.ready`.

## Three kinds of context

| Kind | Contexts | Class | Adds |
|---|---|---|---|
| Page | popup, options, sidepanel, page | ONE subclass of `@omega.js/client`'s base class ([src/page-context.js](../../packages/extension/src/page-context.js)), told apart by the context name | the client's modules as properties (`omega.auth`, `omega.storage`, `omega.bindings`, `omega.firestore`, `omega.analytics`, `omega.utilities`, ...), `omega.signIn()` / `.signOut()`, theme module, auth sync with background |
| Background | background | the extension base ([src/omega.js](../../packages/extension/src/omega.js)) plus its own `omega.auth` | the auth source of truth (its own Firebase app, `omega.auth.user`, `.listen()`, `.signIn()`, `.signOut()`), the pages of the website as links (`omega.deepLink`, [auth.md](auth.md#links-into-the-extension)), the worker's `message` event, livereload in development |
| Light | content, offscreen | the extension base | content runs the affiliatizer over the host page; offscreen hosts long-running work. Neither has auth |

The members every context carries (`context`, `extension`, `logger`, `messenger`) come from ONE home, `contextMembers()` in [src/omega.js](../../packages/extension/src/omega.js), which both the base class and the page subclass use.

## The build module

`@omega.js/extension/build` is the build-time module: one plain object of functions every gulp task, verb, consumer hook and build test reads. No class and no `new`:

```js
const build = require('@omega.js/extension/build');

build.getConfig();         // → RESOLVED config/omega.json5 (targets.extension overlaid; via @omega.js/config)
build.getManifest();       // → parsed src/manifest.json (JSON5)
build.getPackage('project');   // → cwd's package.json
build.getPackage('main');      // → @omega.js/extension's own package.json (src/utils/package-root.js's PACKAGE_JSON)
build.getRootPath('project');  // → process.cwd()
build.getRootPath('main');     // → @omega.js/extension's package root (src/utils/package-root.js's PACKAGE_ROOT)
build.getEnvironment();    // → the lane's OMEGA_ENVIRONMENT
build.getVersion();        // → cwd's package.json version
build.getLiveReloadPort(); // → 35729 by default
build.isBuildMode();       // → boolean
build.actLikeProduction(); // → buildMode || OMEGA_AUDIT_FORCE
build.logger(name);        // → a named build logger
build.reportBuildError(e); // → notifly + log
```

The environment helpers are the same plain functions the runtime contexts call ([src/utils/mode-helpers.js](../../packages/extension/src/utils/mode-helpers.js)). See [environment-detection.md](environment-detection.md).

- **Each one that reads an environment variable takes `{ env }`**, default `process.env`: `getConfig`, `isBuildMode`, `getMode`, `actLikeProduction`, `getLiveReloadPort`, `getDevWebsiteOrigin` and the environment four ([the rule](../shared/config.md#the-env-option)).
- So do `runPlan`, the `build`, `dev`, `clean`, `deploy`, `test` and `update` verbs, and the store publishers. A gulp task is called with a callback alone, so it reads `process.env`.

## Boot flow inside a page context's `initialize()`

1. **Boot the client**: `super.initialize(window.OMEGA_BUILD_JSON?.config)` (the snapshot the one `/build.js` the page template loads first assigns)
2. **Run the theme module**: its default export, called with `{ omega, options }`
3. **Track the launch**: the extension's own launch event, for the launch contexts
4. **Listen to auth**: `omega.auth.listen((state) => { /* { user, denied, stale, termsRequired } */ })`
5. **Install the broadcast / account / sign-out / auth-button listeners**: sign-in from another context, each change of the account handed to background, sign-out propagation, the `.omega-signin` / `.omega-account` triggers
6. **Bind verts**: `[data-omega-vert]` elements, house/company lane only
7. **Start the sync with background**: `syncWithBackground(omega)` from [src/lib/auth-helpers.js](../../packages/extension/src/lib/auth-helpers.js), over `omega.messenger`; see [auth.md](auth.md)
8. **Return the instance**, the sync still running

- So code that needs the person listens (`omega.auth.listen()`), and does not read `omega.auth.user` right after `initialize()`.

- Background's `initialize()` wires the worker's `message` event, then the auth lane (`omega:syncAuth`, `omega:signIn` and `omega:signOut` from the page contexts, the `token` route of the website's sign-in page, the persisted session), then livereload in development.
- The persisted session is restored before the worker answers anything: the messenger holds every message until the restore settles (`omega.messenger.holdUntil()`), and the links wait for it too. So a handler or a route registered on the worker's first turn reads the restored `omega.auth.user`, even for the message or the page that woke the worker. See [auth.md](auth.md).

## See also

- [components.md](components.md): the seven component contexts
- [extension.md](extension.md): the cross-browser chrome.* API wrapper
- [auth.md](auth.md): how background coordinates auth across contexts
- [environment-detection.md](environment-detection.md): `getEnvironment / isTesting / isDevelopment / isProduction`
