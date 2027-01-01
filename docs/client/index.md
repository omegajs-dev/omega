# OMEGA Client (@omega.js/client)

> **Note for contributors and Claude:** This file is the guide for `@omega.js/client` — identity, top-level conventions, and a map to the deep references. It lives in the monorepo's `docs/` tree and is loaded on demand (the omega Claude plugin's hooks inject it by context; the map, `docs/omega.md`, is what every AGENTS.md imports, and only the manager ships the docs). The **meat** (module APIs, patterns, behavior tables) lives in the `docs/client/<topic>.md` files beside this guide. When extending or adding content, write it in the matching `docs/client/*.md` file and cross-link from here — do NOT inline it. If a topic doesn't have a doc yet, create one.

## Identity

OMEGA Client is the browser runtime of the OMEGA stack, with Firebase integration. It runs in the browser, in Electron's renderer process, and inside browser extensions (popups, side panels, option and page contexts). It exports ONE thing: the base class `Omega`, and no instance. Each browser framework subclasses it and exports the one ready-made instance, `omega`. The class provides:

- Authentication, reactive DOM data binding, Firestore, storage, push notifications, error tracking (Sentry), service-worker helpers, DOM/utility functions, and `omega.request()`, the harmonized API-fetch layer (fresh Bearer token, automatic `omega-properties` processing with server usage synced into bindings), each a plain property of the instance
- `omega.auth.user`, always a `User` from `@omega.js/account`, the same class @omega.js/backend builds as `ctx.user`, never null. Signed out, `authenticated` is false and `plan` is basic
  - It holds the stored account as own fields, and `authenticated`, `uid`, `email`, `plan`, `active`, `trialing`, `cancelling`, `everPaid`, `charged` and `agreed` as getters
  - `user.profile` (`displayName`, `photoURL`, `emailVerified`) comes from the sign-in, with one default for a person who has no name or picture ([modules.md § auth.user](modules.md#authuser))
- Lazy Firebase imports to keep consumer bundles small
- Reactive `data-omega-bind` DOM directives on one auth root, `auth.user`, beside the `usage`, `config` and `device` roots

### Consumed by the browser frameworks

OMEGA Client is the base of **@omega.js/web**, **@omega.js/extension** and **@omega.js/desktop**. Each host subclasses `Omega`, adds its own surface, and exports the one instance a consumer imports:

| Host | The instance | The consumer shape |
|---|---|---|
| @omega.js/web | `@omega.js/web/runtime` | The framework boots it; a page, layout, section or global module is `export default async ({ omega, options }) => { }`, and a theme's `_theme.js` exports the same shape. The web page chrome rides on it: `omega.appearance`, `omega.shell`, `omega.motion`, `omega.exitPopup` |
| @omega.js/extension | `@omega.js/extension/{popup,sidepanel,options,page}` | `import omega from '@omega.js/extension/popup'; await omega.initialize();`. The four page contexts are one subclass with a context name; background carries its own `auth` with `.user`, and auth sync rides `omega.messenger` |
| @omega.js/desktop | `@omega.js/desktop/renderer` | `import omega from '@omega.js/desktop/renderer'; omega.initialize().then(() => { });`. `omega.desktop` is the preload's bridge to the main process (`ipc`, `storage`, `theme`, ...) |

## Recommended skills

- **`omega:client`**: the router skill from the omega Claude plugin. The inject hook loads it automatically when the session works inside `packages/client` (own-name match only: a dependency on the runtime says nothing about the session); it points back to this guide + `docs/` (the SSOT).
- **`js:patterns`**: JavaScript/Node.js conventions: file structure, JSDoc, defensive coding (`?.` usage), template literals, `package.json` conventions. Auto-loads when creating new `.js` files or touching JS module structure.

## Quick Start

### For Consuming Projects

OMEGA Client is consumed through @omega.js/web, @omega.js/extension, or @omega.js/desktop: those frameworks build and initialize the instance for you. Inside any consuming code, `omega` is that instance (a web page module receives it; an extension or desktop view imports its context entry):

```javascript
export default async ({ omega, options }) => {
  // Whatever is drawn of a person: called at each change of the account
  omega.auth.listen(({ user }) => {
    if (user.authenticated) { /* signed in: user.plan, user.profile.displayName */ }
  });

  // One question, such as before a request
  const user = await omega.auth.getUser();

  omega.utilities.escapeHTML(untrustedText);
  omega.firestore.doc('users/abc').get();
};
```

### For Framework Development (This Repository)

1. `npm install`: install OMEGA Client's own deps
2. `npm run prepare`: build once, copies `src/` to `dist/` via prepare-package (ES5 transpile)
3. `npm start`: watch mode (rebuild on change)
4. `npm test`: run the tests

> **Important:** OMEGA Client is a library, not an app. There is no `npm run build` / `npm run serve` here. Consume it from inside an @omega.js/web / @omega.js/extension / @omega.js/desktop project for end-to-end behavior.

## Architecture

OMEGA Client exports the base class `Omega` from `src/index.js`, by name and as the default export, and no instance. A consumer never writes `new`: the host framework builds the one instance, and `initialize(configuration)` returns it. `omega.ready` is the same promise `initialize()` settles, so a module that did not boot the instance can still await it.

Every module is a plain property the constructor builds, never a zero-arg method: `storage`, `auth`, `bindings`, `firestore`, `jobs` (the page's side of a [background job](../backend/background-jobs.md)), `payment` (the brand's [prices and plans](modules.md#payment-paymentjs)), `notifications`, `serviceWorker`, `sentry`, `dom`, `utilities` (the untrusted-text surface: `escapeHTML`, `sanitizeURL`, and the escape-first `renderMarkdown` that composes them, plus clipboard/notification/platform helpers), `device` (local install/session stats, binding the `device` key), `verts` (the fallback-ladder ad engine, adblock-safe naming: AdSense provider lane + in-house/company units, shared by web/desktop/extension), and `analytics` (runtime event tracking on every runtime, built on the shared `@omega.js/analytics` core, the one home of GA4 event-name and Measurement Protocol semantics; the extension posts through the Measurement Protocol, web hands the event to the page's own `gtag` so the api_secret never reaches a page, and desktop's renderer forwards over the preload's IPC bridge so the main process is the one sender). `omega.request()` is the harmonized API fetch (the extension background and desktop main each carry one of their own, built once through `createRequest` on their session, and their token sync fetches through it). Firebase modules are dynamically imported to keep the bundle small. Each module that needs the instance receives it in its constructor (`new Auth(omega)`), so nothing imports a singleton.

The rest of `src/modules/` follows one rule:

- **A service the framework builds once is a property**: `omega.triggers` (the click-trigger registry below), `omega.icons` (the Font Awesome auto-render, bound to the surface's icon transport by `omega.icons.start({ resolve })`), `omega.motion` (the shared animation engine behind the `data-omega-*` attributes, classy v2).
- **`FormManager` is a class constructed per form**, and receives the instance first: `new FormManager(omega, '#my-form', options)` (lightweight form state: initializing, ready, submitting).
- **A pure helper stays a plain import by subpath**:
  - `live-page`: the self-refreshing-page kit. `swap` writes a section only when its markup changed, `loading` is the first-paint spinner, and `createFeedPoller` owns the declared feed table, its in-flight count and the keep-last-good-on-failure rule. It takes an `omega.request`-shaped fetcher as an argument.
  - `vert-document`: the ONE vert unit document renderer, for the verts module's promo lane and `@omega.js/backend`'s serve route ([docs/web/ads-system.md](../web/ads-system.md)).
  - `slugify`: the ONE slugifier ([modules.md § Slugify](modules.md#slugify-slugifyjs)).
  - `shuffle`: the ONE shuffle, an even one ([modules.md § Shuffle](modules.md#shuffle-shufflejs)).
  - `text-case`: the ONE home of the casing rules, `upperFirst`, `titleCase`, `humanize`, `kebabTitle`, `sentenceCase` and `camelCase` ([modules.md § Text case](modules.md#text-case-text-casejs)).
  - `amounts`: `toUnitAmount`, `toDecimal`, `currencyDigits` and `afterDiscount`, a sum of money as a whole number, in and out ([modules.md § Amounts of money](modules.md#amounts-of-money-amountsjs)).
  - `price-text`: `priceText`, `moneyText`, `discountText` and `currencySign`, the ONE place a price becomes text ([modules.md § Prices as text](modules.md#prices-as-text-price-textjs)). A page calls `omega.payment.formatPrice()` in its place.
  - `script-json`: `scriptJson`, the ONE way a value is written into a page's script ([modules.md § JSON in a script](modules.md#json-in-a-script-script-jsonjs)).
  - `appearance`: `APPEARANCES`, `pickAppearance` and `followAppearance`, the ONE rule for a light or a dark page on every surface ([modules.md § The look of a page](modules.md#the-look-of-a-page-appearancejs)).
  - `tracking-consent`: `allowsTracking` and `onTrackingAnswer`, the one rule for what needs the visitor's yes ([modules.md § The visitor's answer](modules.md#the-visitors-answer-tracking-consentjs)).
  - `site-path`: `isSitePath`, the ONE home of the return-path rule, for @omega.js/backend's connections route and @omega.js/web's connections callback.
  - `abandoned-cart`: `REMINDER_DELAYS`, `COLLECTION` and `STATUS`, the ONE home of the abandoned-cart contract. Every @omega.js/backend and @omega.js/web file that reads or writes a cart imports it ([docs/backend/payment-system.md](../backend/payment-system.md#abandoned-cart-reminders)).
  - `reveal-stagger`: the ONE reveal stagger. Motion imports it, and `@omega.js/web` prints its source into the head's inline first-paint starter ([docs/shared/theming.md](../shared/theming.md) § Motion library).
  - `identity-paint`: the early script `@omega.js/web` prints into every page's head, to draw the signed-in person from their [saved copy](modules.md#the-saved-copy) ([bindings.md § The early script](bindings.md#the-early-script)).
  - `deep-link`: `createDeepLink`, the ONE listener for the links that open an app ([deep-link.md](deep-link.md)), and `shown-link`, how a log names a link.
  - `sign-in`: `createSignIn`, the ONE way an app signs in through its brand's website ([modules.md § Sign-in of an app](modules.md#sign-in-of-an-app-sign-injs)).
  - `disabled-account`: `ACCOUNT_DISABLED`, the ONE sentence for a person whose account is turned off ([modules.md § An account that is turned off](modules.md#an-account-that-is-turned-off-disabled-accountjs)).
  - `site-page` (`sitePage`, `siteRoute`), `loopback` (`isLoopback`) and `page-of` (`pageOf`): one rule each that more than one surface reads ([modules.md § Addresses](modules.md#addresses-site-pagejs-loopbackjs-page-ofjs-shown-linkjs)).
  - `attribution`: the browser door to `@omega.js/analytics/attribution` (`UTM_KEYS`, `CLICK_ID_KEYS`, `campaignParams`), the one list of the campaign URL parameters, and the readers of the ad platforms' own cookies ([docs/shared/analytics.md](../shared/analytics.md) § Attribution).
  - `path-prefix`, `logger`, `icon-core` and `icon-renderer`.

**The local port chain** (env, then the baked `dev.ports`, then a loud miss, and the host each local URL carries) has one home, `@omega.js/client/modules/dev-ports.js`: [docs/shared/config.md § Port auto-allocation](../shared/config.md#port-auto-allocation-n7).

See [docs/client/architecture.md](architecture.md) for the directory structure and module dependency graph, and [docs/client/modules.md](modules.md) for the API reference of each module.

Pages built on this runtime follow the **page paint contract** ([docs/web/page-contract.md](../web/page-contract.md)): the client fills the `auth`, `usage`, `config` and `device` binding roots by itself, the saved account first, so page code never hides its DOM waiting for a user, `bindings.update()` filters by root key so a spot that must wait for a server answer lives under a root the early paint does not publish, and `FormManager`'s `addGate()` / `resolveGate()` hold a form's submit controls disabled until every async answer it depends on has landed.

### The auth state: one `User`, one state per change

- While a person is signed in, every open page and app follows their record, `users/{uid}`. Each change builds ONE state, `{ user, denied, stale, saved, termsRequired }`, before anything reads it. No page asks for the account again.
- `omega.auth.user` is that `User`, every listener receives that state, and the bindings publish it as `auth.user`.
- `saved` is true for the copy this browser keeps, which the listeners and the bindings get at each start before the server has answered. A listener that acts on the account, and does not only draw it, is set with `{ saved: false }` ([modules.md § The saved account first](modules.md#the-saved-account-first)).
- Which change calls a listener, and where each target's account comes from: [modules.md § The account a target holds](modules.md#the-account-a-target-holds-accountholder).
- `denied` is true only when Firestore rules refused the account read. A document not written yet is the normal state right after signup and reads as an empty account.
- `stale` is true when the account could not be read: `user` is the last one known, and a paid plan in it counts until its renewal date ([modules.md § An account that cannot be read](modules.md#an-account-that-cannot-be-read)).
- `termsRequired` is true once the backend has said that this person has not agreed to the terms ([modules.md § The activity request](modules.md#the-activity-request-activityjs)).
- `omega.auth.listen((state, last) => { })` fires with the saved account, with the server's and at each change of it, a change of the usage counters alone left out, and returns the unsubscribe. Registered after a state landed, it catches up with that state once. `last` is the state it heard before, so one comparison says whether it is somebody else.
- `await omega.auth.getUser()` answers the person once, when no sign-in is on its way to land.
- `omega.auth.signIn()` and `omega.auth.signOut()` mean the whole app, on every target ([modules.md § Sign-in and sign-out by one name](modules.md#sign-in-and-sign-out-by-one-name)).
- `omega.auth.reload()` reads the account anew and tells every listener, for a page with a "Try again" button. A save or a purchase needs no call of it.
- Bindings read the live `User`, so `auth.user.plan`, `auth.user.active` and `auth.user.authenticated` resolve through its getters, and `auth.user.profile.displayName` reads the sign-in's profile. The full path list: [docs/client/bindings.md](bindings.md).

### The init contract: one call, one blob, one mapping

Every surface initializes its instance with the SAME thing: the browser subset of its brand's resolved omega.json5, delivered to every artifact the same way: the ONE `build.js` at its web root that each shell loads with its first script tag and each worker with one `importScripts` line ([docs/shared/config.md](../shared/config.md), "The browser subset"). `self.OMEGA_BUILD_JSON` is there before any bundle runs.

| Surface | The call |
|---|---|
| web | `runtime/boot.js`: `const configuration = window.OMEGA_BUILD_JSON?.config; await omega.initialize(configuration);` |
| extension | the page contexts' shared subclass (`page-context.js`, behind `popup`, `options`, `sidepanel`, `page`): `super.initialize(window.OMEGA_BUILD_JSON?.config)`; the service worker `importScripts('/build.js')` on its first line and reads `serviceWorker.OMEGA_BUILD_JSON.config` |
| desktop | `renderer.js`: the runtime overrides merged over `window.OMEGA_BUILD_JSON.config` by the one merge rule, so an override changes only the keys it names (`brand: { name }` keeps the built `brand.id`), plus the preload's `analyticsBridge` |

The `runtime` fact rides IN that blob, so `omega.utilities.getRuntime()` answers
`'electron'` in a packaged renderer instead of falling through its sniff to `'web'`.

`_processConfiguration()` is the ONE place the canonical config shape becomes this
runtime's contract, so no framework composes a bridge of its own:

- the `client` section IS this contract's top level (`auth`, `consent`, `exitPopup`,
  `serviceWorker`, `env`, …), so `omega.config.consent.config` reads what the brand wrote
  under `client.consent`
- `cloud.config` is the one Firebase home it boots from (`_resolveFirebaseConfig()`)
- `monitoring.providers.sentry` is the one home of the error-reporting settings: a DSN there turns
  reporting on for a production page (any other page loads no SDK), and it replaces a `sentry`
  block anywhere else, so nothing in `client` decides any of it

Defaults fill everything a brand left unsaid (the whole `defaults` object in
`src/index.js`), so an absent section is a default and never a crash. With ONE
exception, and it is deliberate: **`environment` has no default**. A page whose build
forgot to bake the fact would otherwise read as some environment and talk to the wrong
stack. Every OMEGA build bakes it, so its absence is a broken artifact. Pinned by
`test/runtime/config.test.js`.

### The environment (`getEnvironment()` + the three checks)

The instance answers the same four calls every other OMEGA target answers, from
the same module: `@omega.js/config`'s `environment.js`, vendored into this
package at prepare time the way `@omega.js/account` and `@omega.js/monitoring`
are (the contract in full: [docs/shared/config.md](../shared/config.md)).

- `omega.getEnvironment()`: `'development' | 'testing' | 'production'`, exactly one
- `omega.isDevelopment()` / `omega.isProduction()` / `omega.isTesting()`: each DERIVES
  from it, so they can never disagree and `isProduction()` is a real positive check,
  never `!isDevelopment()`

The ONE input in a browser is `config.environment`, the build fact `OMEGA_BUILD_JSON`
carries, and a config without it throws by name rather than reading as "not
development". Every host's instance inherits the four from this base class, so nothing
on a page carries a second copy.

### The wakeup ping (`omega.request(url, { wakeup: true })`)

A fire-and-forget GET that warms a cold backend and nothing else. @omega.js/backend's middleware sees `wakeup` in the request data and answers it BEFORE it loads a route or authenticates ([docs/backend/index.md](../backend/index.md)), so any route warms the same function at the same cost and none of them runs. The call mints no ID token, reads no response body, and resolves rather than throwing when the network is down, so a caller can fire it and move on:

```javascript
import { WAKEUP_ROUTE } from '@omega.js/client/modules/request.js';

omega.request(WAKEUP_ROUTE, { wakeup: true });
```

**One route, every surface.** `WAKEUP_ROUTE` (`/omega/health`) is exported by `modules/request.js` and named by every caller instead of "the route I am about to need": a wakeup never runs a route, so a per-caller route would be a dozen spellings of one warm function — and desktop main and the extension cannot reach a web-side constant anyway ([#644](https://github.com/omegajs-dev/omega/issues/644)).

**Where it fires.** Every entry point whose first user action is a backend call warms it on load, never awaited:

| Surface | Site | The call it is warming for |
|---|---|---|
| @omega.js/web | `/pricing` | the checkout the plan buttons lead to |
| @omega.js/web | `/payment/checkout` | `/omega/payments/intent` |
| @omega.js/web | `/signup` | `/omega/user/activity`, which the page after the sign-up sends |
| @omega.js/web | `/signin` | `/omega/user/activity`, which the page after the sign-in sends |
| @omega.js/web | `/agree` | `/omega/user/activity`, with the ticks of the form |
| @omega.js/web | `/account` | the billing portal, plan switch, cancel, refund, API key, data request, delete |
| @omega.js/web | `/token` | `/omega/user/token` (also where a desktop app and an extension sign in) |
| @omega.js/web | `/connections/callback` | `/omega/user/connections` |
| @omega.js/web | `/feedback` | `/omega/user/feedback` |
| @omega.js/web | `/portal/email-preferences` | `/omega/marketing/email-preferences` |
| @omega.js/web | `/download`, only where the notify-me form renders | `/omega/emails` |
| @omega.js/web | the `newsletter-cta` band — on first FOCUS, not on load | `/omega/marketing/contacts` |
| @omega.js/desktop | the renderer's auth bridge (`_wireAuthBridge`) | `/omega/user/token`, via main's sync-request |
| @omega.js/extension | every surface's `syncWithBackground()` | `/omega/user/token`, via background's sync |

The newsletter band is the one that waits for an interaction: it rides most pages, so a load-time ping would warm a function for every passive visitor scrolling past. A focus is the intent.

**A brand with no backend target** (`omega.config.backend`, a fact each build writes) sends none of this: a wakeup, the activity request and the terms check never reach the network.

Deliberately NOT pinging: the payment confirmation page (it follows the account in Firestore and calls no backend), the contact form (it posts to Slapform, a third party), and the admin dashboard (internal tooling, whose seven load-time fetches are their own warm-up).

### The session probe (`omega.auth.probeSession()`)

One forced token refresh at a moment of doubt, and nothing else ([#798](https://github.com/omegajs-dev/omega/issues/798)). Firebase asks the Auth server about a persisted session at page load and at the hourly refresh and at no other moment, so a revoked, disabled or deleted account keeps an open tab signed in until a reload, and a dev stack whose auth emulator restarted leaves the page holding a session the server no longer has. The probe never asks OUR backend, so dev and production run the same code.

`probeSession()` waits until Firebase has restored the saved session, exchanges the refresh token with the Auth server (`getIdToken(user, true)`) and classifies the answer:

| Result | When | What the client does |
|---|---|---|
| `signed-out` | nobody is signed in | nothing; a probe on a signed-out client is a no-op |
| `alive` | the refresh succeeded | nothing |
| `gone` | one of the three codes that ARE a verdict: `auth/user-token-expired` (expired, revoked, or the account deleted), `auth/user-disabled`, `auth/invalid-refresh-token` | ends this page's own session when that session is still the page's, and its `onAuthStateChanged` emission drives each surface's own policy listener. One that has begun since stays |
| `unknown` | every other error, with an auth code or none | keeps the user: a bad connection, a throttle and a failing Auth server are no verdict on the session, and neither is the "Backend starting" window. The SDK makes a code of whatever text a server fault sends (`auth/the-service-is-currently-unavailable.`), so the verdicts are named and never the faults |

**Three moments, no timer.** The tab coming back into view (`visibilitychange` to visible) and the network coming back (`online`) are wired once per instance beside the auth state listener, guarded for a host with no `document` (the extension's background service worker). The third is a 401 on an authenticated `omega.request()`: the request layer calls its optional `onUnauthorized` dep WITHOUT awaiting it and throws the caller's error unchanged, so nothing waits on a token refresh and a failed probe is never the request's failure. Probes coalesce, one in flight per Auth instance, because focus, online and a 401 arrive together all the time and are all asking the same question. A periodic ping would be a request per open tab for nothing; page load and the hourly refresh stay Firebase's own.

- The first two moments also start the listener on the account again, when an error of Firestore's has ended it (`omega.auth.resume()`, which both of them call).
- When somebody else has signed in and their account has not landed yet, a probe answers `unknown` and signs nobody out. The next moment asks again ([whom a call goes out as](modules.md#whom-a-call-goes-out-as)).

Web, desktop and extension get every bit of this from the client, with no framework code of their own. Web's page auth policy is what redirects on the resulting signed-out state ([docs/web/page-contract.md](../web/page-contract.md)).

### Click triggers (`modules/triggers.js`)

The ONE click-trigger registry every surface shares, `omega.triggers`. A trigger is markup wiring: a class means "clicking this runs that action", with no per-page JS, and the instance owns the single delegated `document` click listener behind all of them.

```javascript
omega.triggers.register('signout', async (event, element) => { /* ... */ });
```

- **The class is always `omega-<name>`**: `omega.triggers.register('signout', …)` answers `.omega-signout`. Callers never spell the class, so the naming can never drift.
- **A click anywhere inside a trigger element counts** (`closest()`), which is what makes icon-only and label-wrapped buttons work. The INNERMOST trigger wins when triggers nest.
- **A trigger class means the framework owns the click**: the registry calls `preventDefault()` + `stopPropagation()` before the handler, so no default navigation and no page-level handler fires behind it.
- **Registration arms the listener**, so a surface may register before or after `omega.initialize()`: order never matters. Re-registering a name REPLACES the handler with a warning; it never stacks, so a double boot cannot double-fire.
- **Who registers what**: the client registers the GENERIC actions, and each surface its own.
  - `omega-signin` and `omega-signout` are the client's, from `auth.setupEventListeners()`, on every page of every target. The first runs `omega.auth.signIn()`. The second confirms, runs `omega.auth.signOut()` and notifies.
  - `omega-account` is @omega.js/desktop's and @omega.js/extension's: it opens the website's `/account`.
  - `omega-password-toggle` (the password eye) is @omega.js/web's, from its global module.
- Transport-free and DOM-only like `motion` / `icon-renderer`: inert where there is no document (desktop main, the extension service worker).

Web's `data-shell-toggle` / `data-shell-dismiss` are NOT triggers — they are @omega.js/web's attribute-driven app-shell contract and stay there.

## File Conventions

- **CommonJS-friendly ES6+** in `src/`. `prepare-package` transpiles to ES5 in `dist/`.
- **`fs-jetpack`** over `fs` / `fs-extra` for any file operations in tests/scripts.
- **No TypeScript** — pure JavaScript library.
- **Template strings** — use backticks for string interpolation.
- **DO NOT modify `_legacy/`** — reference only, frozen for historical context.
- **No backwards compatibility** unless explicitly requested — just change to the new way.
- **Early-return / short-circuit** style throughout — see [docs/client/code-patterns.md](code-patterns.md) for the full code-pattern checklist (`$`-prefixed DOM vars, operators at start of continuation lines, Firestore path syntax, dynamic imports, config deep-merge, event delegation).

## Doc-update parity

Whenever you make a behavioral change (new module, new method, new pattern, removed feature), update:

1. **`README.md`** — user-facing summary
2. **`docs/client/index.md`** (this file) — architecture overview, one paragraph or cross-link
3. **`docs/client/<topic>.md`** — the meat. If a topic doesn't have a doc yet, create one.
4. **`CHANGELOG.md`** — if the project keeps one

Don't ship behavioral changes with stale docs. Validate first, then document — write docs that describe shipped reality, not intentions.

**The four framework guides are structurally MIRRORED** — this guide follows the library subset of that skeleton (the scaffolding frameworks [web](../web/index.md), [backend](../backend/index.md), [desktop](../desktop/index.md), and [extension](../extension/index.md) carry the full skeleton). Never add, rename, or reorder a section here without checking the sibling guides.

## Documentation

Deep references live in `docs/client/`, beside this guide. Treat docs as a first-class deliverable. **Whenever you make a behavioral change, update both this overview AND the relevant `docs/client/*.md` deep reference.**

- [docs/client/architecture.md](architecture.md): the base class and its hosts, directory structure, module dependency graph
- [docs/client/code-patterns.md](code-patterns.md) — early returns, `$`-prefixed DOM vars, logical operator placement, Firestore path syntax, dynamic imports, config deep-merge, event delegation
- [docs/client/modules.md](modules.md): every module: storage, auth (`auth.user`, the account a target holds, one that cannot be read), the sign-in of an app, bindings, requests, Firestore, notifications, the service worker, addresses, deep links, Sentry, DOM, utilities
- [docs/client/bindings.md](bindings.md): `data-omega-bind` deep reference: actions, comma syntax, condition operators, state paths, skeleton loaders, the early script, root-key update filtering
- [docs/client/deep-link.md](deep-link.md): `omega.deepLink`, the one listener for the links that open an app: the routes, the `ctx`, the order, the wait
- [docs/client/build-system.md](build-system.md) — `prepare-package` ES5 transpile, build commands, package exports
- [docs/client/testing.md](testing.md): the suites on the kit's runner, running one file. A case that touches the browser runs in a real Chrome page of its own, through `casePage` from `test/lib/door.js`, which hands it the real client as `omega` ([docs/shared/testing.md § A page case](../shared/testing.md#a-page-case))
- [docs/client/cdp-debugging.md](cdp-debugging.md) — driving a live browser (per-session isolated Chrome via the `chrome-devtools` MCP) to verify @omega.js/client inside a consuming site
- [docs/client/common-tasks.md](common-tasks.md) — adding a utility, adding a module, modifying config defaults, payment config (OMEGA SSOT shape), adding a binding action
- [docs/client/dependencies.md](dependencies.md) — dependencies table + important notes (no TypeScript, prefer fs-jetpack, no backwards-compat requirement, etc.)
