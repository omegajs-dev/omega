# Cross-Context Auth

Browser extensions have multiple isolated JavaScript contexts (background SW, popup, options, sidepanel, pages), and each runs its own Firebase instance. @omega.js/extension syncs them over `omega.messenger`, the one lane between contexts, so a sign-in in one context is reflected in all of them without using `chrome.storage`.

## The core idea

**Background's `omega.auth` is the source of truth.** The page contexts compare their auth state with background's on load, and sync up if different. Sign-in/sign-out events are broadcast from background to everyone.

Every context holds the account as one `User` (`@omega.js/account`), never null, by the same class on every target ([client/modules.md](../client/modules.md#the-account-a-target-holds-accountholder)).

This pattern avoids `chrome.storage` (no cross-context tokens on disk, no race conditions). Firebase persists session state in IndexedDB per-context.

### The account in the background

- **Background reads its own account** whenever its own session signs in, with no page context open: restored by the worker on boot ([Worker-boot flow](#worker-boot-flow)), or signed in from the website's `/token` page ([Sign-in flow](#sign-in-flow)). It asks the backend, `GET /omega/user`, as desktop's main process does.
- **An open page keeps it current.** Each popup, side panel, options page and page follows the record in Firestore, and hands background the WHOLE document at each change. So a plan bought elsewhere reaches `omega.auth.user` in both, and they read the same `user.plan`, `user.active` and `user.roles`.
- Background follows no record itself. Chrome stops an idle worker after 30 seconds, and an open Firestore listener does not keep one awake. It reads the account each time it starts instead.
  - A worker that is never idle, with no page open, keeps the account it started with.
- **A listener hears the account background saved first**, as soon as the worker has its session back, and the backend's after it ([client/modules.md](../client/modules.md#the-saved-account-first)).
  - When somebody else signs in, the listeners hear "signed out" in between, also when the last person's own account had not landed yet.
- **With no answer it keeps the last known account**, `stale: true`, from its copy in the worker's own IndexedDB (key `auth` in `lib/worker-store.js`), until the plan's renewal date ([client/modules.md](../client/modules.md#an-account-that-cannot-be-read)).
- A page hands over only an account it has read, never a saved one or one it could not read, since background keeps its own last one. As it opens it still asks who is signed in, by its uid.
- **In a development and a test build background signs in to the LOCAL auth emulator**, as its pages do and as desktop's main process does. A production build never does. The log says it in one line: `Local build: connecting auth to the emulator at …`.
  - The address comes from the ports the build carries, and is read before Firebase makes anything. A build that carries no port for it fails there, naming it, and restores nothing against the live project.

## Background's API

Background's `omega.auth` has desktop main's `omega.auth` shape, and `omega.request()` is the page contexts' API fetch, on background's own session:

```js
import omega from '@omega.js/extension/background';

await omega.auth.settled;                         // once it is known who is signed in, and what their account holds
omega.auth.user;                                  // a User: the restored session's account, then the one the pages push
await omega.auth.getUser();                       // the same User, once no sign-in is on its way to land
omega.auth.state;                                 // { user, denied, stale, saved }, or null before that
const off = omega.auth.listen(({ user, stale, saved }, last) => { });   // the saved account first, then the backend's
omega.auth.listen({ saved: false }, ({ user }) => { });          // the backend's alone, for a listener that acts
await omega.auth.getIdToken();                    // the restored session's ID token, null with nobody signed in
await omega.auth.getIdToken(false, uid);          // the same for this person alone: rejects when somebody else is signed in
await omega.auth.signIn();                        // the website opens in a new tab; answers the address it opened
await omega.auth.finishSignIn(url);               // whether an address that came in signed somebody in, never rejects
await omega.auth.signInWithCustomToken(token);    // with a token your own code got; answers the Firebase user
await omega.auth.signOut();                       // background and every open page; rejects with the Firebase error

// The page contexts' API fetch: a Bearer token from background's session when signed in
const { notes } = await omega.request('/notes?limit=20');
await omega.request('/notes', { method: 'POST', body: { text } });
```

### A page that has the background call for it

- A page's own `omega.request()` goes out as the person it shows, or not at all ([client/modules.md](../client/modules.md#whom-a-call-goes-out-as)). The background shows nobody. It calls on its own session, which can be somebody else's by then.
- So the page sends the `uid` of its person along, and the background hands it to its call. With somebody else signed in there, nothing is sent and that call rejects. Answer the page with the error's message, which can be shown as it is.

```js
// On the page, as the person presses
const { uid } = omega.auth.user;
await omega.messenger.send({ destination: 'background', command: 'notes:create', payload: { text, uid } });

// In the background, where the message comes in
await omega.request('/notes', { method: 'POST', uid, body: { text } });
```

- A content script knows no person, so it names none. Its call goes out as whoever is signed in to the extension.
- omega's own messages need no `uid`.

## Sign-in flow

```
User clicks .omega-signin (in popup/options/sidepanel/page): omega.auth.signIn() sends `omega:signIn` to background
  ↓
background.js makes a one-time value, keeps it for an hour, and opens the website's /signin in a new tab
  ↓
The person signs in there and presses "Allow" on /token, which then puts ?authToken=xxx in its own address,
beside the one-time value
  ↓
background.js hears the page as a link (tabs.onUpdated), and omega's own `token` route takes it
  ↓
omega.auth.finishSignIn(url) checks the value: only the one that waits goes on
  ↓
background.js signs in to its own Firebase with the token
  ↓
background.js lands its account (GET /omega/user, as at worker boot); messages to
background wait for it, so a background feature never reads the signed-in session as signed out
  ↓
background.js broadcasts `omega:signInWithToken` to all open contexts over the messenger
  ↓
background.js closes the /token tab and shows the tab the person came from again;
a tab the user already closed is logged, and never stops the other step
  ↓
Open contexts receive the broadcast, signInWithCustomToken() locally
```

- It is the one sign-in every target runs on, `createSignIn()` ([docs/client/modules.md](../client/modules.md#sign-in-of-an-app-sign-injs)).
- **The extension finishes only a sign-in it started itself.** A page of the website with a token nobody asked for signs nobody in, and its tab stays open.
- The background opens the tab, so a sign-in goes on when the popup that started it closes. It opens the website of the run (`omega.getWebsiteUrl()`): the local one in development and in tests, `brand.url` in production.
- The background keeps the one-time value and the tab the person came from in an IndexedDB of its own (`lib/worker-store.js`), since Chrome may stop the worker while the person signs in. That needs no permission.
- **A sign-in left halfway**: every open page says so in one line, also one that opens later, until somebody is signed in or the person closes the line.
- No line omega writes to the console holds the token or the one-time value.
- `/token` asks every time, somebody signed in already included, and gets no token before "Allow". A person who has not agreed to the terms does that first.
- Only the page `/token` of that website, and its translated copies such as `/es/token`, signs the extension in. No other page of its host does.
- Each page context tells the backend about the person signed in, in one request (`POST /omega/user/activity`), as every OMEGA surface does ([docs/client/modules.md](../client/modules.md#the-activity-request-activityjs)).

## Links into the extension

- `omega.deepLink` in the background is the same listener desktop has: the routes, the `ctx` and the order are in [docs/client/deep-link.md](../client/deep-link.md).
- The extension has one road: a page of the website of the run (above) that has loaded in a tab. Its route is the page's path, so `https://mybrand.com/notes` is `notes`, and `ctx.tab.id` is the tab.

```js
// src/assets/js/components/background/index.js, at the top of the file
import omega from '@omega.js/extension/background';

omega.deepLink.on('notes', (ctx) => {
  omega.extension.tabs.remove(ctx.tab.id);
});

omega.initialize().then(() => { /* ... */ });
```

- Add a route at the top of the background file. A loaded page wakes a stopped worker, and the route has to be there on the worker's first turn.
- Routes run once the background has its saved session back, so they read the restored `omega.auth.user`.
- A page that no route names changes nothing: it is not kept and not logged.
- omega's own route is `token`, and `:language/token` for the translated copies. A brand that takes the sign-in over adds its route for both and sets `ctx.handled = true`. It can still let omega finish one: `omega.auth.finishSignIn(ctx.url)`.

## Worker-boot flow

An MV3 service worker stops when idle and starts again on the next event, often a content script's message. Background does not wait for a page context to tell it who is signed in:

```
Worker starts (any event: a message, a tab update, an alarm)
  ↓
The messenger holds every message addressed to background
  ↓
Firebase restores the session it persisted in the worker's IndexedDB (authStateReady)
  ↓
Signed in → the listeners hear the saved account, when the worker keeps this person's,
            then background fetches the stored account document (GET /omega/user, on its own session)
            and lands it as omega.auth.user (new User(document, firebaseUser)),
            or with no answer the last known account, stale
Signed out → the signed-out user lands
  ↓
The held messages reach their handlers, which read the restored omega.auth.user
```

- Firebase persistence is the source, not `chrome.storage`: it is the session background already signs into. One function lands the account for the boot restore and the `/token` sign-in alike.
- Until the account or the signed-out user has landed `omega.auth.state` is `null`, and a listener hears the saved account at most. So nothing hears "signed out" for a session that is only being restored.
- A document fetch that fails or takes longer than 10 seconds (offline, the API down) lands the last known account, `stale: true` ([above](#the-account-in-the-background)). The next page that has read the account hands over a fresh one.
- Firebase boots only when `cloud.config` carries an `apiKey`, the rule every other surface follows. Without one, background writes one line in the log, adds no `token` route and releases its messages at once.
- The monorepo's root extension auth suite ([test/e2e/extension-auth.serial.test.js](../../test/e2e/extension-auth.serial.test.js), in root `npm test`) proves both flows in a real Chrome, against the real emulator and the playground's real website.
  - A page of the local website with a real token nobody asked for signs nobody in.
  - The popup presses "Sign in". A persona signs in in the tab that opened and presses "Allow" on `/token`, which signs the worker in.
  - The signed-in worker saves a note, Chrome stops it, and a `notes:count` from an extension page with no omega context wakes it and gets the signed-in count.

## Context-load flow

When a popup/options/sidepanel/page boots:

```
Context loads
  ↓
The client boots. omega.initialize() resolves here: nothing below holds the page
  ↓
The page knows who is signed in (await omega.auth.getUser())
  ↓
Sends `omega:syncAuth` to background over omega.messenger: the local identity, the account document
(user.toJSON()) and `denied`. A page that could not read its account sends its uid alone
  ↓
Background compares UIDs:
  - Same UID (including both null) → in sync, and background lands the account it was sent
  - Different UID, background signed in   → background fetches fresh custom token from server,
                                            sends to context, context signs in
  - Background signed out, context signed in → tells context to sign out
Its answer also says whether a sign-in waits, so a page that opens later shows the line too
```

- The same message goes out again at each change of the account, while somebody is signed in. A sign-out goes its own way, below.
- An answer that comes after a newer sign-in or sign-out is dropped.
- Code that reads `omega.auth.user` right after `omega.initialize()` can find nobody for a moment. Listen instead, or ask once: `omega.auth.listen()`, `await omega.auth.getUser()`.

## Sign-out flow

```
User clicks .omega-signout and confirms: omega.auth.signOut() sends `omega:signOut` to background
  ↓
background.js signs out its Firebase, and forgets a sign-in that still waits
  ↓
background.js broadcasts `omega:signOut` to all contexts
  ↓
All contexts sign out
```

- `omega.auth.signOut()` means the whole extension, on a page and in the background alike. It settles once background has signed out, and rejects when it could not. The page's own session ends a moment later, on background's word.
- A page whose own session Firebase has ended signs itself out. `setupSignOutListener()` tells background, which then goes the same way.
- **A page never reports back a sign-out that background asked for**, whatever account lands on it meanwhile. So one sign-out goes around once, and somebody who signs in again right after it stays signed in.
  - The person's own next sign-out on that page is reported. So is one after a sign-out that failed there: the page kept its person.
- A page takes a new sign-in once its running sign-out is over.
- A page that reports a sign-out while nobody is signed in ends no sign-in that waits: the person has just started it.

## Required setup

1. **Set `brand.url`** in `config/omega.json5`: a production build opens that website for the
   sign-in, and background.js watches its host for the answer on `/token`:
   ```jsonc
   {
     brand: {
       id: 'tabblar',
       url: 'https://tabblar.com',   // ← required for the sign-in
     },
   }
   ```
   A development and a test build take the local website, whose address the build carries.
   (`cloud.config.authDomain` is the brand host too, since the website build
   self-hosts Firebase's `/__/auth/*` handler, but it plays no role in this
   flow: the extension only watches the website of the run.)
2. **Add `tabs` permission** to `src/manifest.json`: without it `chrome.tabs.onUpdated` names no address, so neither the sign-in nor any other link reaches the background.
   - Host permissions in its place rarely name the local site. A sign-in then opens a page the extension cannot see, and the log says that it cannot end.

## Functions in `lib/auth-helpers.js`

[src/lib/auth-helpers.js](../../packages/extension/src/lib/auth-helpers.js):

| Function | Purpose |
|---|---|
| `syncWithBackground(omega)` | Called on context boot, awaited by nobody. Compares the context's UID with background's, pushes the account document, syncs if different. |
| `setupAccountListener(omega)` | Hands background each change of the account this context follows, never a saved one or one it could not read. |
| `setupAuthBroadcastListener(omega)` | Listens for background's broadcasts: a sign-in, a sign-out, and a sign-in that begins or ends its wait. |
| `setupSignOutListener(omega)` | Notifies background when this context signs out, unless background asked for it. |
| `setupAuthEventListeners(omega)` | Registers the extension's own `omega-account` click trigger on @omega.js/client's shared registry, which holds `omega-signin` and `omega-signout` already. |

Every page context's `initialize()` calls these automatically. See [contexts.md](contexts.md).

- To open another page of the website, use the wrapper: `omega.extension.tabs.create({ url })`.

## Auth button classes

Add these classes to HTML elements to wire up auth UI without writing JS:

| Class | Action |
|---|---|
| `.omega-signin` | Runs `omega.auth.signIn()`: opens the website's `/signin` in a new tab. Once its answer is back, every context is signed in. |
| `.omega-signout` | Asks, then runs `omega.auth.signOut()`: signs every context out through background. |
| `.omega-account` | Opens the website's `/account` in a new tab, on the same website as `.omega-signin`. |

## Reactive bindings

@omega.js/client's bindings drive `data-omega-bind` attributes for show/hide/text/attr based on auth state. The auth root is `auth.user`, the `User` written out:

```html
<!-- Sign-in button shown when logged out -->
<button class="btn omega-signin" data-omega-bind="@show !auth.user.authenticated">
  Sign In
</button>

<!-- Account UI shown when logged in -->
<div data-omega-bind="@show auth.user.authenticated" hidden>
  <img data-omega-bind="@attr src auth.user.profile.photoURL">
  <span data-omega-bind="@text auth.user.profile.displayName"></span>
  <button class="omega-account">Account</button>
  <button class="omega-signout">Sign Out</button>
</div>
```

| Binding | Behavior |
|---|---|
| `@show auth.user.authenticated` | Element visible only when signed in |
| `@show !auth.user.authenticated` | Element visible only when signed out |
| `@show auth.user.active` | Element visible only on an active paid plan |
| `@text auth.user.profile.displayName` | Element text content set from path |
| `@text auth.user.plan` | Same: any path under `auth.user.*` |
| `@attr src auth.user.profile.photoURL` | Set element attribute from path |

These bindings live in @omega.js/client, not @omega.js/extension, but they're how every @omega.js/extension extension surfaces auth state in views.

## Important implementation details

1. **Nothing in `chrome.storage`.** That would need a permission every brand has to explain to the stores. Firebase persists sessions in IndexedDB per-context. @omega.js/client handles UI bindings off those persisted sessions, and background restores its own on every worker start.
   - Beside the session each context keeps a copy of the account, with no token and no key: a page in its `localStorage`, background in its own IndexedDB ([client/modules.md](../client/modules.md#the-saved-copy)).

2. **Firebase in service workers requires static imports.** A service worker cannot fetch code at runtime under MV3, so dynamic `import()` is not an option there. @omega.js/extension's background.js uses static `import { initializeApp } from 'firebase/app'`.

3. **Config path is fixed.** The host whose pages count as links, and the path the site stands under, come from `omega.getWebsiteUrl()`: omega.json5's `brand.url`, or the local site's address in a development or test build. Both are in the snapshot the bundle task writes, `build.js`.

4. **Tabs permission required.** Without it no page reaches `omega.deepLink`, the sign-in's `/token` included.

## See also

- [contexts.md](contexts.md): each page context's `initialize()` wires the auth helpers
- [components.md](components.md) — which contexts participate in auth sync
- [extension.md](extension.md) — `chrome.tabs.onUpdated` access via the extension wrapper
