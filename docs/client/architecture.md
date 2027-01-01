# Architecture

## The Base Class and Its Hosts

`src/index.js` exports the base class `Omega` (by name and as the default export) and no instance. Each browser framework subclasses it and exports the ONE instance a consumer uses:

| Host | The instance |
|---|---|
| @omega.js/web | `@omega.js/web/runtime` (adds `appearance`, `shell`, `motion`, `exitPopup`) |
| @omega.js/extension | `@omega.js/extension/{popup,sidepanel,options,page}` (one subclass with a context name) |
| @omega.js/desktop | `@omega.js/desktop/renderer` (adds `desktop`, the preload's bridge to main) |

```javascript
// A web page module: the host hands the instance in
export default async ({ omega, options }) => {
  omega.auth.listen(({ user }) => { /* drawn at each change of the account */ });
  omega.utilities.escapeHTML(untrustedText);
  omega.config.environment; // 'development' | 'testing' | 'production'
};
```

**A consumer never writes `new`**: the host builds the instance, `initialize(configuration)` returns it, and `omega.ready` is the same promise. Every module is a plain property the constructor builds (`omega.auth`, never `omega.auth()`), and each module that needs the instance receives it in its constructor (`new Auth(omega)`), so no module imports a singleton.

## Directory Structure

```
@omega.js/client/
├── src/                       # Source code (ES6+)
│   ├── index.js               # The Omega base class, initialization, Firebase setup
│   └── modules/               # Feature modules
│       ├── activity.js        # The one request after a sign-in or a sign-up, and the terms check
│       ├── analytics.js       # Runtime event tracking (@omega.js/analytics core)
│       ├── appearance.js      # The one rule for a light or a dark page, on every surface
│       ├── auth.js            # Firebase Auth, and the account the page follows: auth.user, getUser, listen, signIn, signOut
│       ├── bindings.js        # Reactive DOM data binding
│       ├── chat.js            # The brand's chat widget, told who is signed in by the account listener
│       ├── deep-link.js       # createDeepLink(): the one listener for links that open an app
│       ├── device.js          # Local device stats
│       ├── dom.js             # pageDocument, loadScript, ready, whenParsed (the parse wait), whenSettled (the settle scheduler), replaceChildren
│       ├── firebase-databases.js # Frees a page of the one before it, while Firebase makes its databases
│       ├── firebase-services.js # The Firestore and messaging loaders (first use, never boot)
│       ├── firestore.js       # Firestore wrapper with chainable queries
│       ├── form-manager.js    # FormManager, constructed per form with the instance
│       ├── icons.js           # omega.icons: the Font Awesome auto-render
│       ├── identity-paint.js  # The web's early script, which draws the saved copy of the signed-in person
│       ├── jobs.js            # omega.jobs: starts and follows the backend's background jobs
│       ├── notifications.js   # FCM push notifications, and when a person is asked about them
│       ├── payment.js         # omega.payment: the brand's prices and plans
│       ├── request.js         # omega.request() and createRequest()
│       ├── sentry.js          # Error tracking integration
│       ├── service-worker.js  # SW registration and messaging
│       ├── sign-in.js         # createSignIn(): the one way an app signs in through its website
│       ├── storage.js         # localStorage/sessionStorage wrapper
│       ├── triggers.js        # omega.triggers: the click-trigger registry
│       ├── utilities.js       # Helper functions (clipboard, escape, etc.)
│       ├── tracking-consent.js # Whether the visitor's answer allows Google's ads or a recording
│       ├── verts.js           # The fallback-ladder ad engine: the ladder and its slots
│       ├── vert-units.js      # The two units it mounts: the house unit and the promo
│       ├── motion.js          # createMotion(), the factory behind omega.motion
│       └── …                  # Plain helpers: live-page, vert-document, path-prefix,
│                              #   logger, icon-core, icon-renderer, features,
│                              #   reveal-stagger, site-page, loopback, page-of,
│                              #   shown-link, sign-in-method, field-error,
│                              #   file-accept, form-focus, form-secrets,
│                              #   form-fields, price-text, script-json, shuffle,
│                              #   background-job, write-out, disabled-account
├── dist/                      # Transpiled ES5 output (generated)
└── test/                      # Tests
```

## Module Dependencies

```
Omega (index.js)
├── Storage (standalone, no deps)
├── Auth → Omega (bindings, storage, firestore, Firebase), AccountHolder from @omega.js/account, Activity
├── Bindings → Omega
├── Firestore → Omega (loadFirebaseFirestore)
├── Jobs → Omega (firestore, auth, storage, request)
├── Notifications → Omega (storage, firestore, serviceWorker, loadFirebaseMessaging)
├── Payment → Omega (config)
├── ServiceWorker → Omega
├── Sentry → Omega (dynamic import once the page is idle), @omega.js/monitoring/browser
├── Triggers, Icons, Motion (standalone services, built once)
├── DOM utilities (standalone)
└── Utilities → Omega
```

## Firebase Initialization

`initialize(config)` boots Firebase only when a usable web SDK config resolves:

- `_resolveFirebaseConfig()` reads `cloud.config` alone, the omega.json5 home every surface passes through. It only counts when **at least one value is non-empty**: a config merge can hand a Firebase-less site all empty strings, and those resolve to `null` (no init, no URL derivation).
- Initialization additionally requires a **non-empty `apiKey`**: the SDK cannot boot without one (it crashes the page with `auth/invalid-api-key`). Configs carrying only `projectId` still resolve for `getApiUrl()`, which derives from `brand.url` through `apiAddress` and reads the blob's `projectId` only on a default Pages host, but Firebase itself stays uninitialized and the console logs `[Firebase] Skipped: config has no apiKey ...` (same idiom as `[Analytics] Skipped:`).

### What boot loads, and what waits for first use

`_initializeFirebase()` imports and creates the Firebase **app and auth only** (plus App Check when it is on); the auth emulator connects there on a local stack. Firestore and messaging load on first use, each through ONE memoized loader on the instance:

| Loader | Resolves | Readers |
|---|---|---|
| `omega.loadFirebaseFirestore()` | the one Firestore instance. On a local stack the Firestore emulator is connected inside the loader, before the instance reaches any reader. | the `omega.firestore` wrapper, which `auth.js` follows the signed-in account through, and @omega.js/web's admin pages |
| `omega.loadFirebaseMessaging()` | the one Messaging instance, or `null` where the browser has no service worker or Push API | `notifications.js` (subscribe, unsubscribe, token, foreground messages) |

- Both import their SDK, create the instance and resolve the same promise to every caller, so two callers at once share one import and one instance. The loaders live in `src/modules/firebase-services.js`; the memo is the instance's.
- "Firebase is configured" means `omega.firebaseApp` exists, and every caller gates on it first: a loader called on a page with no Firebase app rejects by name. A signed-out visitor on a page with no Firestore reader never downloads the Firestore SDK.
- `notifications.isSupported()` stays synchronous: the browser's own support (Notification, service worker, Push API) and a configured Firebase, never the messaging SDK.
- The boot starts the service worker's registration and never waits for it. `omega.serviceWorker.registered` is the promise of it, which `notifications.js` awaits before it asks or reads a token.
- The `firebaseFirestore` and `firebaseMessaging` getters are gone; [breaking-changes.md](../shared/breaking-changes.md) has the step.

#### A page that is left while it starts

- Chrome keeps a page that was left, so that Back is instant. It also keeps one it is still making a database for, and every later ask for that database waits, in every tab of the site. The next page would then sit without its account.
- Chrome drops a kept page when a message reaches it over a `BroadcastChannel`. So `src/modules/firebase-databases.js` holds the channel `omega:firebase-databases` for as long as Firebase makes databases in a page, and posts on it all that time:

| Held through | From | Until |
|---|---|---|
| the start of a page (`announceStart`) | Firebase Auth is made | the sign-in's database and Firebase's own are there |
| the load of messaging (`announceDatabases`) | its instance is made | Firebase's `isSupported()` has answered |

- **Call either one in the same task as the ask for the databases.** Chrome never puts a page away in the middle of a task.
- For a signed-in person the channel is held until Google has answered about the account. So a page left before that loads anew on Back. A page whose start is over comes back at once.
- Only Firebase's inside tells when its own databases are there. Where it does not, the page warns once and holds the channel for good: it finds its account, and loads anew on Back.
- A browser with no `BroadcastChannel` starts the page without it.

## Sentry Initialization

`initialize()` never waits on the Sentry SDK: with Sentry on, `omega.sentry.schedule()` installs the early-error buffer at once and loads `@sentry/browser` once the page has settled (`dom.js`'s `whenSettled`). The SDK replays the buffer when it lands, so each early error is captured once; with Sentry off there is no buffer and no SDK import. The contract: [docs/shared/monitoring.md § When Sentry starts](../shared/monitoring.md#when-sentry-starts).
