<p align="center">
  <a href="https://itwcreativeworks.com">
    <img src="https://cdn.itwcreativeworks.com/assets/itw-creative-works/images/logo/itw-creative-works-brandmark-black-x.svg" width="100px">
  </a>
</p>

<p align="center">
  <strong>OMEGA Client</strong> — the shared frontend runtime (auth, data binding, storage, push notifications, error tracking) embedded by
  <a href="../web/">@omega.js/web</a>,
  <a href="../desktop/">@omega.js/desktop</a>, and
  <a href="../extension/">@omega.js/extension</a>.
</p>

## Table of Contents
- [Installation](#installation)
- [Requirements](#requirements)
- [Quick Start](#quick-start)
- [Supported Environments](#supported-environments)
- [Features](#features)
- [Configuration](#configuration)
- [API Reference](#api-reference)
  - [The omega Instance](#the-omega-instance)
  - [Storage API](#storage-api)
  - [Authentication](#authentication)
  - [Data Binding System](#data-binding-system)
  - [Firestore](#firestore)
  - [Push Notifications](#push-notifications)
  - [Service Worker](#service-worker)
  - [Sentry Error Tracking](#sentry-error-tracking)
  - [DOM Utilities](#dom-utilities)
  - [Utility Functions](#utility-functions)
- [HTML Data Attributes](#html-data-attributes)
- [Direct Module Imports](#direct-module-imports)
- [Browser Support](#browser-support)
- [Projects Using This Library](#projects-using-this-library)
- [Support](#support)

## Installation
```shell
npm install @omega.js/client
```

## Requirements
- **Node.js**: >= 12
- **Browser**: Modern browsers (ES6+ support, transpiled to ES5 for older browsers)

**Note**: This library does not include TypeScript definitions.

## Quick Start

`@omega.js/client` exports the base class `Omega` and no instance. @omega.js/web, @omega.js/extension and @omega.js/desktop each subclass it and export the one ready-made instance, `omega`, and they initialize it for you: a web page module receives it (`export default async ({ omega, options }) => { }`), an extension context imports `@omega.js/extension/<context>`, a desktop view imports `@omega.js/desktop/renderer`. A consumer never writes `new`.

The host initializes the instance with the brand's browser config; `initialize()` returns the instance, and `omega.ready` is the same promise:

```javascript
// Inside a host framework: `omega` is its instance
await omega.initialize({
  environment: 'production',
  buildTime: Date.now(),
  brand: {
    id: 'my-app',
    name: 'My Application'
  },
  cloud: {
    config: {
      apiKey: 'your-api-key',
      authDomain: 'your-app.com', // brand host: the site self-hosts /__/auth/*
      projectId: 'your-project-id',
      storageBucket: 'your-app.appspot.com',
      messagingSenderId: '123456789',
      appId: '1:123456789:web:abcdef'
    }
  }
});

console.log('OMEGA Client initialized!');
```

Anywhere after that:

```javascript
omega.auth.listen(({ user }) => {
  if (user.authenticated) showPlan(user.plan); // at each change of the account
});
omega.utilities.escapeHTML(untrustedText);
```

## Supported Environments

OMEGA Client is designed to work in multiple environments:

| Environment | Support | Notes |
|-------------|---------|-------|
| **Web** | Full | Primary target, works with webpack bundlers |
| **Electron** | Full | Works in renderer process |
| **Chrome Extension** | Full | Content scripts and popup pages |
| **Firefox Extension** | Full | Content scripts and popup pages |
| **Safari Extension** | Partial | Basic functionality supported |

## Features
- **Firebase v12 Integration**: Modern Firebase Auth, Firestore, and Cloud Messaging
- **Data Binding System**: Reactive DOM updates with `data-omega-bind` attributes
- **Storage API**: Enhanced localStorage/sessionStorage with path-based access and JSON serialization
- **Utilities**: `clipboardCopy()`, `escapeHTML()`, `sanitizeURL()`, `renderMarkdown()`, `getContext()`, `showNotification()`, `getPlatform()`, `getBrowser()`, `getRuntime()`, `isMobile()`, `getDevice()`
- **DOM Utilities**: Dynamic script loading with retry/timeout support
- **Service Worker Management**: Registration, messaging, and state tracking
- **Push Notifications**: Firebase Cloud Messaging with auto-subscription
- **Error Tracking**: Sentry integration with recorded visits that show no text and no picture
- **App Check**: Optional reCAPTCHA Enterprise protection
- **Version Checking**: Auto-reload when new version is deployed
- **HTML Data Attributes**: Automatic `data-platform`, `data-browser`, `data-runtime`, `data-device` on `<html>`

## Configuration

> **Local stack = local Firebase, zero flags.** When `environment` is `'development'`, or `'testing'` with a resolved `dev.ports` map (the desktop boot lane and the extension's emulator run bake one), the client auto-connects the REAL Auth + Firestore SDKs to the local emulator suite and routes the API to the local ports, never live Firebase. `omega dev` injects development automatically; a testing page with no map stays live; production builds never connect. There is deliberately no live-Firebase opt-out for dev: build production locally if you truly need live.
>
> **Dev ports (N7):** the client reads the port map from `config.dev.ports`, which `omega dev` bakes into the page, with `window.__OMEGA_DEV_PORTS__` under it (a test driver's, for a page that carries none). A port neither names throws, naming the build step that writes the map, before Firebase makes anything: no classic number is assumed. The emulator connects and `getApiUrl()` read it, so bumped ports (a second brand's concurrent stack) reach the browser. Dev `getApiUrl()`: mapped `https` → `omega serve`'s mkcert proxy, `https://localhost:<port>`; else mapped `hosting` → plain `http://127.0.0.1:<port>` (the hosting emulator speaks http).

### Full Configuration Reference

```javascript
await omega.initialize({
  // Environment: 'development' or 'production'
  environment: 'production',

  // Build timestamp for version checking
  buildTime: Date.now(),

  // Brand information
  brand: {
    id: 'my-app',                    // Used for custom protocol URLs
    name: 'My Application',
    description: 'App description',
    type: 'Organization',
    images: {
      brandmark: 'https://example.com/logo.png',
      wordmark: 'https://example.com/wordmark.png',
      combomark: 'https://example.com/combomark.png'
    },
    contact: {
      email: 'support@example.com',
      phone: '+1-555-0123'
    }
  },

  // The Firebase web config, and the push notifications' VAPID public key
  cloud: {
    config: {
      apiKey: 'your-api-key',
      authDomain: 'your-app.com', // brand host: the site self-hosts /__/auth/*
      projectId: 'your-project-id',
      storageBucket: 'your-app.appspot.com',
      messagingSenderId: '123456789',
      appId: '1:123456789:web:abcdef'
    },
    messaging: {
      vapidKey: 'your-vapid-key'       // Optional
    }
  },

  // Firebase App Check
  firebase: {
    appCheck: {
      enabled: false,
      config: {
        siteKey: 'your-recaptcha-enterprise-site-key'
      }
    }
  },

  // Authentication settings
  auth: {
    config: {
      redirects: {
        authenticated: '/account',     // Redirect after login
        unauthenticated: '/signup'     // Redirect when not logged in
      }
    }
  },

  // Sentry error tracking: a DSN here turns reporting on
  monitoring: {
    providers: {
      sentry: {
        dsn: 'https://your-sentry-dsn',
        replaysSessionSampleRate: 0.01,  // One visit in a hundred is recorded, the default. 0: none
        replaysOnErrorSampleRate: 0.01   // The same of the visits that meet an error
      }
    }
  },

  // Push notifications
  pushNotifications: {
    enabled: true,
    config: {
      autoRequest: 60000,              // Ask 60s after the first click on a page (0: never by itself)
      timeout: 604800000               // Never ask the same browser twice in 7 days by itself
    }
  },

  // Service worker
  serviceWorker: {
    enabled: true,
    config: {
      path: '/service-worker.js'
    }
  },

  // Version checking (auto-reload on new version)
  refreshNewVersion: {
    enabled: true,
    config: {
      interval: 3600000                // Check every hour (1000 * 60 * 60)
    }
  },

  // Valid hosts for auth redirects (security)
  validRedirectHosts: ['example.com', 'app.example.com']
});
```

### Configuration Notes

- **One blob from every surface**: web, desktop and the extension all hand over
  `OMEGA_BUILD_JSON.config`, the browser-safe subset of the brand's resolved
  `omega.json5` ([#894](https://github.com/omegajs-dev/omega/issues/894)). The client
  maps that canonical shape onto the reference above itself: the `client` section IS this
  top level (so a brand's `client.consent` reads as `config.consent`), `cloud.config` is
  the Firebase home it boots from, and `monitoring.providers.sentry` is the one
  error-reporting switch: a DSN there turns reporting on, and nothing else does.
- **Timeout values** can be specified as strings with math expressions: `'1000 * 60 * 60'` (evaluated safely)
- **Deep merge**: Your config is deep-merged with defaults, so you only need to specify what you want to change
- **Firebase required**: Most features require Firebase to be configured and enabled

## API Reference

### The omega Instance

The host framework's instance extends the `Omega` base class; every module is a plain property:

```javascript
// Modules
omega.storage;        // Storage API
omega.auth;           // Firebase Auth wrapper (omega.auth.user is the current User)
omega.bindings;       // Data binding system
omega.firestore;      // Firestore wrapper
omega.jobs;           // Background jobs of the backend: watch(), writeOut(), follow()
omega.payment;        // The brand's prices and plans: currency, products, product(), unitAmount(), formatPrice()
omega.notifications;  // Push notifications
omega.serviceWorker;  // Service worker management
omega.sentry;         // Error tracking
omega.dom;            // DOM utilities
omega.utilities;      // Utility functions
omega.verts;          // Verts (provider ladder + in-house fallback units); Google's ads wait for the visitor's yes
omega.device;         // Local device stats
omega.analytics;      // Runtime event tracking
omega.triggers;       // Click-trigger registry (omega.triggers.register('name', handler))
omega.icons;          // Font Awesome auto-render
omega.motion;         // Motion engine behind the data-omega-* attributes

// Helper methods
omega.request('/omega/user/token', { method: 'POST' }); // API fetch with a fresh Bearer token, sent as the person the page shows or not at all
omega.getEnvironment();                         // 'development' | 'testing' | 'production'
omega.isDevelopment();                          // Also isProduction(), isTesting()
omega.getApiUrl();                              // Get API URL (api.<brand.url host>)
omega.isValidRedirectUrl('https://...');        // Validate redirect URL

// Firebase instances (after initialization)
omega.firebaseApp;                     // Firebase App instance (present = Firebase is configured)
omega.firebaseAuth;                    // Firebase Auth instance
await omega.loadFirebaseFirestore();   // Firestore instance, loaded on first use
await omega.loadFirebaseMessaging();   // FCM instance on first use, null without service worker or push support

// Configuration
omega.config;            // Access full configuration
omega.ready;             // The promise initialize() settles
```

### Storage API

Enhanced localStorage and sessionStorage with path-based access:

```javascript
const storage = omega.storage;

// LocalStorage (persists across browser sessions)
storage.set('user.name', 'John');
storage.set('user.preferences', { theme: 'dark', lang: 'en' });

const name = storage.get('user.name');                    // 'John'
const theme = storage.get('user.preferences.theme');      // 'dark'
const all = storage.get();                                // Entire storage object
const fallback = storage.get('missing.path', 'default');  // 'default'

storage.remove('user.name');
storage.clear();

// SessionStorage (cleared when browser closes)
storage.session.set('temp.token', 'abc123');
storage.session.get('temp.token');
storage.session.remove('temp.token');
storage.session.clear();
```

**Features**:
- Automatic JSON serialization/deserialization
- Nested path access using dot notation
- Fallback to in-memory storage if localStorage unavailable
- Uses lodash `get`/`set` for reliable path access

### Authentication

Firebase Authentication, and the signed-in account as one `User` that follows the person's record by itself:

```javascript
const auth = omega.auth;

// Fires with the account this browser saved (`saved: true`), then with the server's, and at
// each change of it, such as a plan that was just bought in another tab. `last` is the state
// this listener heard before, null at first
const unsubscribe = auth.listen(({ user, denied, stale, saved }, last) => {
  if (last?.user.uid !== user.uid) {
    console.log('Somebody else, or nobody:', user.uid);
  }
});

// The server's account alone, for a listener that acts: it sends, pays, deletes or leads away
auth.listen({ saved: false }, ({ user }) => { /* ... */ });

// One question: the person, once the server has said who that is
const person = await auth.getUser();

// The last account the server told of, any time (a signed-out User until auth settles)
if (auth.user.authenticated) {
  console.log('Logged in as:', auth.user.profile.displayName);
}

// Read the account anew, for a "Try again" button. A purchase or a save needs no call of it
const { user } = await auth.reload();

// Start the brand's sign-in: a website opens /signin and comes back, an app opens the website
await auth.signIn();

// Sign in on this page, with what a form of yours asked for
await auth.signInWithEmailAndPassword('user@example.com', 'password');

// Sign in with custom token (from backend)
await auth.signInWithCustomToken('custom-jwt-token');

// Get the ID token of the person the page shows, for API calls. With somebody else signed in it rejects
const idToken = await auth.getIdToken();
const freshToken = await auth.getIdToken(true); // Force refresh

// Sign out, of the whole app where the page is one of an app
await auth.signOut();

// Stop the listener
unsubscribe();
```

**Auth State Design**:

On page load, Firebase Auth takes time to restore the user session. Then the page follows the person's record, and each change of it builds ONE state (`{ user, denied, stale, saved, termsRequired }`) before anything reads it. Every listener, `auth.user` and the bindings hold that same `User`. `auth.settled` resolves the first time a state lands, so consumers never see an intermediate/unknown state.

- The listeners and the bindings get the account this browser saved first, `saved: true`, as soon as Firebase has named the person. `auth.user`, `auth.settled` and `auth.getUser()` wait for the server's ([docs/client/modules.md](../../docs/client/modules.md#the-saved-account-first)).
- A listener fires at each change of the account, a change of the usage counters alone left out. Registered after a state already landed, it catches up with that state once, asynchronously.
- For one answer there is `await auth.getUser()`. A listener takes no `once` ([docs/client/modules.md](../../docs/client/modules.md#getuser-the-person-once)).
- `stale` is true when the account could not be read, on a lost connection say: `user` is the last one known, and a paid plan in it counts until its renewal date ([docs/client/modules.md](../../docs/client/modules.md#an-account-that-cannot-be-read)).
- `denied` is true only when Firestore rules refused the account read. An account document not written yet (right after signup) is a normal, empty account.
- `termsRequired` is true once the backend has said that this person has not agreed to the terms. A website leads them to `/agree`.

**`auth.user` is a `User`** (from `@omega.js/account`, the same class the backend builds as `ctx.user`), never null:

```javascript
{
  // The stored account document, as own fields
  auth: { uid: 'abc123', email: 'user@example.com' },
  subscription: { product: { id: 'premium' }, status: 'active', /* ... */ },
  roles: { admin: false, betaTester: false },
  // ...every other schema field

  // Getters, computed on every read
  authenticated: true,   // a non-empty uid
  uid: 'abc123',
  email: 'user@example.com',
  plan: 'premium',       // effective plan right now ('basic' if cancelled/suspended)
  active: true,          // active, trialing, or cancelling
  trialing: false,       // an unexpired trial on an active paid plan
  cancelling: false,     // a cancellation pending on an active paid plan
  everPaid: true,        // a payment start date exists
  charged: true,         // a payment service will still take money for the plan
  agreed: true,          // agreed to the terms

  // From the sign-in, not the stored document
  profile: {
    displayName: 'John Doe',   // Else a linked provider's, the email prefix, or 'User'
    photoURL: 'https://...',   // Else a linked provider's, or the initials on one color per person
    emailVerified: true,
  },
}
```

`user.toJSON()` returns the stored document alone, so storing or sending a `User` carries one shape.

- The browser keeps a copy of the whole account until the person signs out, the API key and the tokens of connected services left out. The next page shows the name and the picture from its first frame, and a page with no connection still has the last account.
- After a sign-in and a sign-up the client tells the backend about the person by itself, in one request (`POST /omega/user/activity`). Nothing on the page waits for it. A brand with no backend sends none.
- An app signs in through the brand's website, a desktop app and an extension alike: `omega.auth.signIn()` opens it. The module behind it, `createSignIn()`, is in [docs/client/modules.md](../../docs/client/modules.md#sign-in-of-an-app-sign-injs).

**HTML Auth Classes**:
- `.omega-signout` - Sign out button (shows confirmation dialog). In a desktop window and on an extension page it signs the whole app out
- `.omega-signin` - Sign in button, on every page of every target

Usage:
```javascript
auth.listen(({ user }) => {
  if (!user.active) {
    // User is on free plan or subscription ended
  }

  if (user.trialing) {
    // Show trial banner
  }

  if (user.cancelling) {
    // Show "your plan will cancel at end of period" notice
  }

  // user.plan is the effective plan ID
  const product = products.find(p => p.id === user.plan);
});
```

**⚠️ Auth State Timing**:

`auth.user` reads the current state directly: before auth settles it is the signed-out `User`. `auth.getIdToken()` and `omega.request()` wait until Firebase has restored the saved session, so both work right after a page load.

```javascript
// ❌ Reads signed out on page load: the account has not landed yet
if (auth.user.active) { showProTools(); }

// ✅ Drawn at each change of the account, a new plan or another person included
auth.listen(({ user }) => drawProTools(user.active));

// ✅ One question, asked once
if ((await auth.getUser()).active) { startExport(); }

// ✅ Waits by itself. null with nobody signed in
const token = await auth.getIdToken();
```

- **A call goes out as the person the page shows, or not at all.** When somebody else has signed in, `omega.request()` and `auth.getIdToken()` reject with the code `person-changed`, and nothing is sent. The error's message can be shown as it is.
- A press that waits before its call names who pressed: take `auth.user.uid` first, then `omega.request(path, { uid })`. All of it: [docs/client/modules.md](../../docs/client/modules.md#whom-a-call-goes-out-as).

### Data Binding System

Reactive DOM updates with `data-omega-bind` attributes:

#### Basic Text Binding
```html
<!-- Display text content (default action) -->
<span data-omega-bind="auth.user.email"></span>
<span data-omega-bind="@text auth.user.profile.displayName"></span>
```

#### Input/Textarea Value Binding
```html
<input data-omega-bind="@value settings.email" />
<textarea data-omega-bind="@value user.bio"></textarea>
```

#### Conditional Visibility
```html
<!-- Show when truthy -->
<div data-omega-bind="@show auth.user.authenticated">Welcome back!</div>

<!-- Hide when truthy -->
<div data-omega-bind="@hide auth.user.authenticated">Please log in</div>

<!-- Negation -->
<div data-omega-bind="@show !auth.user.authenticated">Not logged in</div>

<!-- Comparisons -->
<div data-omega-bind="@show auth.user.plan === 'premium'">Premium content</div>
<div data-omega-bind="@hide settings.notifications === false">Notifications on</div>
```

#### Attribute Binding
```html
<img data-omega-bind="@attr src auth.user.profile.photoURL" />
<a data-omega-bind="@attr href settings.profileUrl">Profile</a>
<input data-omega-bind="@attr disabled auth.loading" />
```

#### Style Binding
```html
<!-- CSS custom properties -->
<div data-omega-bind="@style --rating-width ratings.percent"></div>

<!-- Inline styles -->
<div data-omega-bind="@style background-color theme.primary"></div>
```

#### Multiple Actions
Combine actions with commas:
```html
<img data-omega-bind="@show auth.user.authenticated, @attr src auth.user.profile.photoURL, @attr alt auth.user.profile.displayName" />
```

#### JavaScript API
```javascript
const bindings = omega.bindings;

// Update context data
bindings.update({
  settings: { theme: 'dark', email: 'user@example.com' },
  custom: { value: 123 }
});

// Get current context
const context = bindings.getContext();

// Clear all bindings
bindings.clear();
```

#### Skeleton Loaders
```html
<!-- Shows shimmer animation until bound -->
<span data-omega-bind="auth.user.profile.displayName" class="omega-binding-skeleton"></span>
```

The skeleton automatically:
- Displays shimmer animation while loading
- Fades in smoothly when data arrives
- Adds `omega-bound` class when complete
- Respects `prefers-reduced-motion`

#### Supported Actions

| Action | Syntax | Description |
|--------|--------|-------------|
| `@text` | `@text path` | Set text content (default) |
| `@value` | `@value path` | Set input/textarea value, and its default, so a form's reset goes back to the bound value. What a person typed stays for that person, typed before the script ran or before they signed in too: another person who signs in never gets it, and a field the browser filled in again after Back or a reload takes the bound value |
| `@show` | `@show condition` | Show element if truthy |
| `@hide` | `@hide condition` | Hide element if truthy |
| `@attr` | `@attr name path` | Set attribute value |
| `@style` | `@style prop path` | Set CSS property or variable |

### Firestore

Simplified Firestore wrapper with chainable queries. The Firestore SDK loads on the first read, through `omega.loadFirebaseFirestore()`, never at boot:

```javascript
const db = omega.firestore;

// Document operations - two syntax options
await db.doc('users/user123').set({ name: 'John', age: 30 });
await db.doc('users', 'user123').update({ age: 31 });

const docSnap = await db.doc('users/user123').get();
if (docSnap.exists()) {
  console.log('Data:', docSnap.data());
  console.log('ID:', docSnap.id);
}

await db.doc('users/user123').delete();

// Collection queries
const snapshot = await db.collection('users').get();
console.log('Count:', snapshot.size);
console.log('Empty:', snapshot.empty);
snapshot.docs.forEach(doc => {
  console.log(doc.id, doc.data());
});

// Query with filters (chainable)
const results = await db.collection('users')
  .where('age', '>=', 18)
  .where('active', '==', true)
  .orderBy('metadata.created.timestampUNIX', 'desc')
  .limit(20)
  .get();

// Pagination by id: the next page begins after the last one of this page
const page2 = await db.collection('users')
  .orderBy('__name__')
  .limit(20)
  .startAfter(lastId)
  .get();
```

**Where Operators**: `<`, `<=`, `==`, `!=`, `>=`, `>`, `array-contains`, `in`, `array-contains-any`, `not-in`

### Push Notifications

Firebase Cloud Messaging integration:

```javascript
const notifications = omega.notifications;

// Check support
if (notifications.isSupported()) {
  console.log('Push notifications available');
}

// Check subscription status
const isSubscribed = await notifications.isSubscribed();

// Ask now, or at the next click where the browser wants one. It waits for no rest
notifications.ask();

// Subscribe, for a button that says so: asks at once
try {
  const result = await notifications.subscribe();
  console.log('Token:', result.token);
} catch (error) {
  if (error.message.includes('permission')) {
    console.log('User denied permission');
  }
}

// Unsubscribe
await notifications.unsubscribe();

// Get current token, null until the person has allowed notifications
const token = await notifications.getToken();

// Listen for foreground messages
const unsubscribe = await notifications.onMessage((payload) => {
  console.log('Received:', payload);
});

// Sync subscription with auth state
await notifications.syncSubscription();
```

**Features**:
- Stores subscription in localStorage and Firestore
- Tracks device context (platform, runtime, device)
- Asks by itself 60 seconds after the first click on a page, and never twice in 7 days ([when a person is asked](../../docs/client/modules.md#when-a-person-is-asked))
- `notifications.isAsking()` is true while the browser's question stands
- Syncs with user authentication state
- Asks nobody where the brand has them off (`client.pushNotifications.enabled: false`): `subscribe()` answers `{ subscribed: false, token: null }`. `notifications.isOn()` says which it is

### Service Worker

Service worker registration and messaging:

```javascript
const sw = omega.serviceWorker;

// Check support
if (sw.isSupported()) {
  console.log('Service workers available');
}

// Register (done automatically during init if enabled)
const registration = await sw.register({
  path: '/service-worker.js',
  scope: '/'
});

// The page's registration once it is made, or null where there is none
await sw.registered;

// Wait for ready state
await sw.ready();

// Get registration
const reg = sw.getRegistration();

// Post message with response
try {
  const response = await sw.postMessage({
    command: 'cache-clear',
    payload: { pattern: '*.js' }
  }, { timeout: 5000 });
  console.log('Response:', response);
} catch (error) {
  console.error('Timeout or error:', error);
}

// Listen for messages from service worker
const unsubscribe = sw.onMessage('notification-click', (data, event) => {
  console.log('Clicked:', data);
});

// Get current state
const state = sw.getState(); // 'none', 'installing', 'waiting', 'active', 'unknown'
```

### Sentry Error Tracking

Automatic error tracking with Sentry:

```javascript
const sentry = omega.sentry;

// Capture an exception
try {
  throw new Error('Something went wrong');
} catch (error) {
  sentry.captureException(error, {
    tags: { feature: 'checkout' },
    extra: { orderId: '12345' }
  });
}
```

**Automatic Features**:
- Environment and release tracking from config
- User context from auth state (uid, email)
- Session duration tracking
- Filters out Lighthouse and automated browsers (Selenium, Puppeteer)
- Records one visit in a hundred with every text scrambled and every picture an empty box, on a website only of a visitor who allows analytics ([what a recording hides](../../docs/shared/monitoring.md#recorded-visits))
- Loads no SDK and sends nothing on a page outside a production run (development or testing)
- Starts once the page is idle, never on the boot path: errors before then wait in the early-error buffer (`window.__OMEGA_EARLY_ERRORS`) and are captured once when the SDK loads, and so is a `captureException()` call made before it

### DOM Utilities

```javascript
import { loadScript, ready } from '@omega.js/client/modules/dom.js';
// Or: const { loadScript, ready } = omega.dom;

// Wait for DOM ready
await ready();

// Load external script
await loadScript({
  src: 'https://example.com/script.js',
  async: true,
  defer: false,
  crossorigin: 'anonymous',
  integrity: 'sha384-...',
  timeout: 30000,
  retries: 2,
  parent: document.head,
  attributes: { 'data-custom': 'value' }
});

// Simple string syntax
await loadScript('https://example.com/script.js');
```

**loadScript Options**:

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `src` | string | required | Script URL |
| `async` | boolean | `true` | Load asynchronously |
| `defer` | boolean | `false` | Defer execution |
| `crossorigin` | boolean/string | `false` | CORS setting |
| `integrity` | string | `null` | SRI hash |
| `timeout` | number | `60000` | Timeout in ms |
| `retries` | number | `0` | Retry attempts |
| `parent` | Element | `document.head` | Parent element |
| `attributes` | object | `{}` | Custom attributes |

### Utility Functions

```javascript
import {
  clipboardCopy,
  escapeHTML,
  sanitizeURL,
  renderMarkdown,
  showNotification,
  getPlatform,
  getBrowser,
  getRuntime,
  isMobile,
  getDevice,
  getContext
} from '@omega.js/client/modules/utilities.js';
// Or: const utils = omega.utilities;

// Copy to clipboard (rejects when the clipboard refuses — catch it)
await clipboardCopy('Text to copy');
await clipboardCopy(document.querySelector('#input')); // From element

// Escape HTML (XSS prevention)
const safe = escapeHTML('<script>alert("xss")</script>');
// '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'

// Sanitize a URL (returns '' for javascript:, data:, and every non-http(s) scheme)
sanitizeURL('https://example.com/a'); // 'https://example.com/a'
sanitizeURL('javascript:alert(1)');   // ''

// Render untrusted text as safe markup — escape-first mini-markdown
// (headings, fenced + inline code, lists, bold/italic, http(s) links only)
renderMarkdown('## Spec\n\nOne **bold** and `code`.');
// '<h5 class="h6 mt-3 mb-2">Spec</h5><p>One <strong>bold</strong> and <code>code</code>.</p>'

// Show notification (Bootstrap-styled)
showNotification('Success!', { type: 'success', timeout: 5000 });
showNotification('Error!', 'danger');
showNotification(new Error('Failed'), { timeout: 0 }); // No auto-dismiss

// Platform detection
getPlatform(); // 'windows', 'mac', 'linux', 'ios', 'android', 'chromeos', 'unknown'

// Browser detection
getBrowser(); // 'chrome', 'firefox', 'safari', 'edge', 'opera', 'brave', null

// Runtime detection
getRuntime(); // 'web', 'browser-extension'

// Device detection
isMobile();   // true/false
getDevice();  // 'mobile' (<768px), 'tablet' (768-1199px), 'desktop' (>=1200px)

// Full context
getContext();
// {
//   client: { language, mobile, device, platform, browser, vendor, runtime, userAgent, url },
//   geolocation: { ip, country, region, city, latitude, longitude }
// }
```

**showNotification Options**:

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `type` | string | `'info'` | `'info'`, `'success'`, `'warning'`, `'danger'` |
| `timeout` | number | `5000` | Auto-dismiss after ms (0 = never) |

- It returns the element it put on the page, so code can remove one that never goes by itself.

## HTML Data Attributes

OMEGA Client sets these attributes on the `<html>` element during initialization:

```html
<html data-platform="mac" data-browser="chrome" data-runtime="web" data-device="desktop">
```

| Attribute | Values | Description |
|-----------|--------|-------------|
| `data-platform` | `windows`, `mac`, `linux`, `ios`, `android`, `chromeos`, `unknown` | Operating system |
| `data-browser` | `chrome`, `firefox`, `safari`, `edge`, `opera`, `brave` | Browser name |
| `data-runtime` | `web`, `browser-extension` | Runtime environment |
| `data-device` | `mobile`, `tablet`, `desktop` | Device type by screen width |

**CSS Usage**:
```css
/* Platform-specific styles */
[data-platform="ios"] .download-btn { display: none; }
[data-platform="windows"] .app-icon { content: url('windows-icon.png'); }

/* Browser-specific styles */
[data-browser="safari"] .webkit-fix { -webkit-transform: translateZ(0); }
[data-browser="firefox"] .gecko-fix { overflow: hidden; }

/* Device-responsive styles */
[data-device="mobile"] .sidebar { display: none; }
[data-device="desktop"] .mobile-menu { display: none; }
```

## Direct Module Imports

Import individual modules to reduce bundle size:

```javascript
// Storage only
import Storage from '@omega.js/client/modules/storage.js';
const storage = new Storage();

// Utilities only
import { clipboardCopy, escapeHTML } from '@omega.js/client/modules/utilities.js';

// DOM utilities only
import { loadScript, ready } from '@omega.js/client/modules/dom.js';

// The base class a host framework extends
import { Omega } from '@omega.js/client';
```

**Available Modules**:
- `@omega.js/client/modules/storage.js` - Storage class
- `@omega.js/client/modules/utilities.js` - Utility functions
- `@omega.js/client/modules/dom.js` - DOM utilities
- `@omega.js/client/modules/auth.js` - Auth class (constructed with the instance)
- `@omega.js/client/modules/bindings.js` - Bindings class (constructed with the instance)
- `@omega.js/client/modules/firestore.js` - Firestore class (constructed with the instance)
- `@omega.js/client/modules/jobs.js` - Jobs class (constructed with the instance)
- `@omega.js/client/modules/payment.js` - Payment class (constructed with the instance)
- `@omega.js/client/modules/notifications.js` - Notifications class (constructed with the instance)
- `@omega.js/client/modules/service-worker.js` - ServiceWorker class (constructed with the instance)
- `@omega.js/client/modules/sentry.js` - Sentry class (constructed with the instance)

## Browser Support

OMEGA Client is transpiled to ES5 for broad browser support:

| Browser | Version | Support |
|---------|---------|---------|
| Chrome | 60+ | Full |
| Firefox | 55+ | Full |
| Safari | 11+ | Full |
| Edge | 79+ | Full |
| IE | 11 | Not supported |

**Notes**:
- Service Workers require HTTPS (except localhost)
- Push Notifications require Service Worker support
- Some features use modern APIs with fallbacks

## Projects Using This Library

- [Somiibo](https://somiibo.com/): A Social Media Bot with an open-source module library
- [JekyllUp](https://jekyllup.com/): A website devoted to sharing the best Jekyll themes
- [Slapform](https://slapform.com/): A backend provider for HTML forms on static sites
- [SoundGrail Music App](https://app.soundgrail.com/): A resource for producers, musicians, and DJs
- [Hammock Report](https://hammockreport.com/): An API for exploring and listing backyard products

*Want your project listed? [Open an issue](https://github.com/omegajs-dev/omega/issues)!*

## Support

If you're having issues or have questions:
- [Open an issue](https://github.com/omegajs-dev/omega/issues) on GitHub
- Include code samples and relevant files to help us help you faster

## License

[Elastic License 2.0](LICENSE). The source is free to use and modify; a license key unlocks payments in production deploys and removes the attribution (local dev and test payments are always free); and you may not offer `@omega.js/client` to third parties as a hosted or managed service.
