# Auth: `omega.auth` and the state sync

@omega.js/desktop keeps Firebase auth state in sync across all processes (main + every renderer window). **Main is the source of truth**, renderers reflect: the same pattern as @omega.js/extension's background and page contexts. In main the lib is `omega.auth` ([src/lib/auth.js](../../packages/desktop/src/lib/auth.js)); in a renderer `omega.auth` is @omega.js/client's Auth module. Both sides hold the account as one `User` (`@omega.js/account`), never null.

## Why this exists

In Electron, you can't just initialize Firebase in the renderer and forget about it:

- Multiple renderer windows would each have their own Firebase instance with no coordination.
- Main-process code (tray, menu, deep-link routes) needs to know who's signed in.
- A deep-link auth-token (`myapp://auth/token?authToken=...`) arrives in main, but the user's UI lives in the renderer: somebody has to bridge them.

The bridge handles all three.

## How it works

```
┌─────────────────────────────────────────────────────────────┐
│  MAIN (lib/auth.js, omega.auth)                         │
│  - Owns Firebase Auth instance ("omega-auth" app)              │
│  - Source of truth for auth state                           │
│  - Listens for desktop:auth:* IPC from renderers                 │
│  - Broadcasts desktop:auth:* IPC to all renderers on changes     │
└─────────────────────────────────────────────────────────────┘
              ▲                     │ broadcasts
              │ sync-request        ▼
┌──────────────────────────┐  ┌──────────────────────────┐
│  RENDERER (window 1)     │  │  RENDERER (window 2)     │
│  @omega.js/client + Firebase  │  │  @omega.js/client + Firebase  │
└──────────────────────────┘  └──────────────────────────┘
```

### Signing in

**An app never collects credentials.** There is no login form to build: `.omega-signin` in a view and `omega.auth.signIn()`, in a window and in main alike, open the brand's website in the person's own browser. Never open its `/signin` page yourself: the app waits for no answer then, and takes none.

- It is the one sign-in every target runs on, `createSignIn()` ([client/modules.md](../client/modules.md#sign-in-of-an-app-sign-injs)). `lib/_sign-in.js` is the desktop's part of it: how a page opens, and how the answer comes back.
- **The app finishes only a sign-in it started itself.** A link with a token nobody asked for signs nobody in.

1. Main makes a one-time value, keeps it for an hour in `omega.storage`, and opens the website's `/signin`.
2. The person signs in there and lands on `/token`, which names the app, shows the account and asks. It asks every time, somebody signed in already included, and a person who has not agreed to the terms does that first.
3. Once they press "Allow", the page gets a custom token and sends it to the app's own address, with the one-time value beside it.
4. The `auth/token` route hands that address to `omega.auth.finishSignIn(url)`, which signs in only when the value is the one that waits. Any other answer is refused, with one line in the log.
5. Main signs in to its own Firebase, sends the token to the windows (`desktop:auth:sign-in-with-token`), and brings the main window up.
6. Each window signs in with the same token, to its own Firebase.

**The app's own address**

| The app | Where the answer comes |
|---|---|
| packaged | `<brand.id>://auth/token`, a link of the app ([deep-link.md](deep-link.md)) |
| a development or test run | `http://127.0.0.1:<port>/auth/token`, a small server of the app: no system knows the link type of a development app |

- The server starts with the first sign-in and stays up until the app quits. It checks nothing: it says "You can close this tab and go back to" the app, and hands the answer to the `auth/token` route like a real link. After a restart its port is another, so press "Sign in" again.
- The website sends an answer to an address on this computer only while it runs in development too, as the one a development app opens does.
- **An app that was closed** signs in too: the value is on the disk, so the link of the answer opens an app that knows it started this sign-in.
- **A sign-in left halfway**: every window says so in one line, also one that opens later, until somebody is signed in or the person closes the line.
- **A sign-out ends a sign-in that still waits**, when somebody was signed in.
- **A token goes nowhere else.** Main hands one only to a page of the app's own files (`<app>/dist`) or of the brand's website, none is stored, and no line of `runtime.log` holds one: a link is written up to its `?`.

### A window that shows the website

- The website has a session of its own, so main sends each window whose page is on it along when the app's session changes. A window that shows anything else is left alone.

| The app | Where the window goes |
|---|---|
| signs in | the website's `/signin` with a token, and back to its page as the new person |
| signs out, when somebody was signed in | the website's `/signin`, which signs out there and keeps the page to come back to |

- It holds for every `BrowserWindow`, one you made yourself included.
- A sign-in made inside that window is the website's own. The app does not follow it.

### A renderer loads: the sync with main

When a renderer window opens (cold or warm), it asks main for the current state:

1. Renderer sends `desktop:auth:sync-request` IPC with its current UID (or null), once Firebase has restored the window's own saved session.
2. Main waits for its own restored session too, then compares with its own UID. So nobody is taken for signed out in the first moments of a start:
   - **Same UID** → no sync needed, returns `{ needsSync: false }`.
   - **Main signed out, renderer signed in** → returns `{ needsSync: true, signOut: true }`. Renderer signs out.
   - **Main signed in, renderer not (or different user)** → main fetches a fresh custom token from `POST ${apiUrl}/omega/user/token` (responds `{ token }`) and returns `{ needsSync: true, customToken, user }`. Renderer signs in with that token.
   - **The same, for a page that is neither the app's own nor the website's** → `{ needsSync: false, reason: 'foreign-page' }`, and no token.
3. Every answer also says whether a sign-in waits (`signInWaiting`), so the window shows the line too.
4. A sign-in or a sign-out that comes while main is asked is newer than its answer, which is dropped then.

- **The window's `omega.initialize()` does not wait for this**: with a slow network it would hold the whole page. So code that reads `omega.auth.user` right after it can find nobody for a moment. Listen instead, or ask once: `omega.auth.listen()`, `await omega.auth.getUser()`.

### Sign-out flow

`omega.auth.signOut()` is one call in main and in a window, and signs the whole app out from both. A click on any `.omega-signout` element runs it too (@omega.js/client's trigger: confirm, then `desktop:auth:sign-out` to main). Either way:

1. Main signs out its own Firebase.
2. Main broadcasts `desktop:auth:sign-out` IPC to all renderers.
3. Each renderer signs out its own Firebase, on that broadcast alone (the clicked window included), so nothing signs out twice. A window's own session ends a moment after the call has settled.

- A failed sign-out stops at step 1: nothing is broadcast, `omega.auth.signOut()` rejects with the Firebase error in main and in the window, and the `.omega-signout` trigger shows its failure notice.
- **No call signs out one window alone.** A window whose own session Firebase has ended signs itself out, and main stays signed in.

## Public API

### Main process (`omega.auth`)

```js
// Wait until it is known who is signed in and what their account holds. It never rejects.
await omega.auth.settled;

// The account, always a `User`: signed out before that, and again the moment the session ends.
omega.auth.user;
//   → User: .authenticated .uid .email .plan .active .trialing .cancelling .everPaid .charged .agreed,
//     .roles, .subscription, ..., .profile { displayName, photoURL, emailVerified }

// The same `User` for one question, once no sign-in is on its way to land. It never rejects.
await omega.auth.getUser();

// The newest landed `{ user, denied, stale, saved }`, or null while the account is still on its way
omega.auth.state;

// Subscribe to state changes (e.g. to refresh tray/menu items). Called with the account main
// saved (`saved: true`), then with the backend's and at each change, beside the state it heard
// before (`last`). Main never says "signed out" before it knows.
const off = omega.auth.listen(({ user, stale, saved }, last) => {
  omega.tray.refresh();
  omega.menu.refresh();
});
off();   // unsubscribe

// Hear the backend's account alone, in a listener that acts: it sends, pays or opens something
omega.auth.listen({ saved: false }, ({ user }) => { /* ... */ });

// Start a sign-in: the website opens in the person's browser. Answers the address it
// opened, and rejects when it could open none.
await omega.auth.signIn();

// Finish it with the address that came in. omega's own auth/token route calls this; a
// route of yours hands it `ctx.url`. Answers whether it signed somebody in, never rejects.
await omega.auth.finishSignIn(url);

// Sign in with a custom token your own code got, main and every window with it. Answers
// the Firebase user, and rejects with the Firebase error when the sign-in fails.
await omega.auth.signInWithCustomToken(token);

// Fresh Firebase ID token for calling authenticated backend routes from main
// (send as `Authorization: Bearer <token>`). It waits for the restored session, and
// answers null when nobody is signed in. With a `uid` it is for that person alone, and
// rejects when somebody else is signed in: getIdToken(false, uid).
await omega.auth.getIdToken();

// Or let the instance fetch: @omega.js/client's request, built once on main,
// attaches that token itself (the renderer's and the extension's shape).
await omega.request('/notes', { method: 'POST', body: { text: 'hi' } });

// Sign main out and broadcast the sign-out to every renderer. Answers nothing, and rejects
// with the Firebase error when the sign-out fails: nothing is broadcast then.
await omega.auth.signOut();
```

### The account in main

- **Main finds out by itself who is signed in and what they pay for**, with no window open. It restores its session from its own vault, then reads the account over the backend, `GET /omega/user`: at a start, and after each sign-in.
- `omega.auth.settled` is what main code waits on. It resolves at the latest ten seconds after the session is restored, and as soon as it is known that nobody is signed in: with no session, no cloud in the config, or a Firebase that does not start.

| Waits for the account | Does not wait |
|---|---|
| main code that asks: `await omega.auth.settled`, or `await omega.auth.getUser()` | `omega.initialize()` |
| the links that came in during the start ([deep-link.md](deep-link.md)) | opening a window, and every message of one: the storage, the theme, the icons, the menu |

- **After that main follows its windows.** It cannot run Firestore, so it follows no record itself. Each window does, and pushes the WHOLE stored document at each change (`desktop:auth:account-resolved`, uid-guarded).
  - So a plan bought in the browser reaches `omega.auth.user` in main by itself. `user.plan`, `user.active` and `user.roles.admin` read the same there as in the window.
  - A push that comes while main still reads is newer, and main drops its own answer. Two windows push the same change, and main's listeners hear it once.
  - A change of the usage counters alone is not pushed. They come along with the next change.
- An app with no window at all, not even a hidden one, hears of a change at its next start, at a sign-in and at the renewal date.
- **A listener hears the account main saved first**, as soon as the session is restored, and the backend's after it ([client/modules.md](../client/modules.md#the-saved-account-first)). Whatever waits in the table above waits for the backend's.
  - When somebody else signs in, the listeners hear "signed out" in between, also when the last person's own account had not landed yet. Whoever waits, `getUser()`, `settled` and the links of the start, waits on for the new person.
- **With no answer, main keeps the last known account**, `stale: true`, from its copy in the app's store ([storage.md](storage.md#the-keys-main-keeps-for-itself)). So a start with no connection has the last known plan, until its renewal date. At that date main asks the backend once more. The rule is every target's: [client/modules.md](../client/modules.md#an-account-that-cannot-be-read).
- A window pushes only an account it has read, never a saved one or one it could not read, since main keeps its own last one.

### Renderer process (the renderer's `omega`)

```js
// The renderer's own account, from @omega.js/client
omega.auth.user;                        // a User, the same class main holds
await omega.auth.getUser();             // the same, once it is known who that is
omega.auth.listen(({ user, denied, stale, saved }, last) => { });

// Start a sign-in through main: the website opens in the person's browser, and main and
// every renderer sign in once its answer is back. Answers the address it opened, and
// rejects when no page could be opened.
await omega.auth.signIn();

// Sign the whole app out, through main (broadcasts to every renderer). Rejects with the
// Firebase error when the sign-out fails, and the .omega-signout trigger shows its
// failure notice.
await omega.auth.signOut();
```

- A window asks main for no account. It follows the person's record itself, and main's account comes from it.

The renderer's `omega.initialize()` automatically:
- Boots @omega.js/client (so renderer-side Firebase is available).
- Wires the auth bridge (`desktop:auth:sync-request` on load + listens for broadcasts).
- Carries the auth click triggers, so a view signs in with markup alone. @omega.js/client's
  `.omega-signin` runs `omega.auth.signIn()` (`desktop:auth:sign-in`) and its `.omega-signout`
  runs `omega.auth.signOut()` (`desktop:auth:sign-out`). The desktop's own `.omega-account` opens
  the website's `/account` page in the user's browser (`desktop:auth:open-account`).
- Runs @omega.js/client's **full auth cycle** (`omega.auth.listen()`): waits for auth to settle,
  follows the account in Firestore, lands one `User` at each change, and auto-populates the
  **`data-omega-bind` bindings**, so @omega.js/desktop app views use the same reactive HTML as
  every OMEGA browser surface (`@show auth.user.authenticated`, `@text auth.user.plan`,
  `@show auth.user.plan === 'premium'`, see docs/client/bindings.md). Each change of the
  account goes to main (`desktop:auth:account-resolved`), and is offered again whenever
  main announces a state change, so a renderer that resolved before main signed in still delivers.
- Tells the backend about the person signed in, in one request (`POST /omega/user/activity`), as every OMEGA surface does ([docs/client/modules.md](../client/modules.md#the-activity-request-activityjs)).

You don't write any of this — it just works.

## Session persistence (main)

Renderers persist their Firebase sessions in IndexedDB for free (browser contexts).
Main is Node — Firebase defaults to in-memory there — so @omega.js/desktop plugs in its own vault:
**`lib/auth-persistence.js`**, a strategy behind a custom Firebase
`Persistence` (the `getReactNativePersistence()` shape).

- **`safeStorage`** (default) — values encrypted via Electron `safeStorage` (macOS
  Keychain / Windows DPAPI / kwallet-gnome) before touching disk
  (`{userData}/omega-auth-session.json` holds base64 ciphertext only). This is the same
  os_crypt machinery Chromium uses for its cookie jar — stronger than browser
  IndexedDB/localStorage, which are plaintext LevelDB on disk.
- **`none`**: the opt-out. The session is held in memory, so a restart signs the person out.
- Any other word warns in the log, and keeps no session.

```jsonc
{
  "omega": {
    "authPersistence": "safeStorage"   // 'safeStorage' (default) | 'none'
  }
}
```

A TEST RUN is always `none`, whatever this config says, on the main and boot layers
alike: the harness never signs a real user in, so it never asks the OS keychain
([#907](https://github.com/omegajs-dev/omega/issues/907), the mechanics in
[test-framework.md](test-framework.md)).

Storage only — distribution across processes stays the IPC sync protocol above.
The session restores at boot (offline included: no network round trip), so a restart
keeps the user signed in, and main then reads [the account](#the-account-in-main).

## Config

```jsonc
{
  "cloud": {
    "provider": "firebase",
    "config": {
      "apiKey":            "...",
      "authDomain":        "myapp.com",
      "projectId":         "myapp",
      // ... etc.
    }
  }
}
```

Firebase boots only when `cloud.config` carries an `apiKey`, the rule @omega.js/client follows in every renderer. With no `apiKey` (a missing config, or the all-empty blob the default config ships), `omega.auth` logs one plain line at log level that Firebase is skipped, never loads or initializes Firebase, and runs in no-op mode (`user` stays the signed-out `User`, every IPC handler still answers, everything else returns harmless defaults).

## Firebase (bundled)

Firebase is **bundled from @omega.js/desktop's module context** (@omega.js/client owns it in @omega.js/desktop's dependency tree), the same treatment `json5` gets in main.

If you're building a no-auth Electron app, just leave `cloud.config` empty — the bridge is a clean no-op.

In a development run and a test run (`omega.isDevelopment()`, `omega.isTesting()`) main signs in to the LOCAL auth emulator, as its windows do. A production run never does.

- So a development app signs in with the accounts of the local backend, never with those of the live project. "Switch account" in the [DEV panel](dev-palette.md) opens the local website, where you pick a seeded one and press "Allow".
- The address is `getAuthEmulatorUrl(omega)` from `src/utils/url-helpers.js`, `http://127.0.0.1:<port>`. The port is `OMEGA_AUTH_PORT` when the CLI that booted the stack published one, then the `dev.ports.auth` value the bundle baked into `OMEGA_BUILD_JSON` (a packaged main process has no parent env, [#745](https://github.com/omegajs-dev/omega/issues/745)), then a throw naming the port.
- It is read before Firebase makes anything. So a build that carries no port restores no session against the live project: the log names what is missing, and main says that nobody is signed in.
- It is the same client chain `getApiUrl()` delegates to ([environment-detection.md](environment-detection.md)), and @omega.js/extension's background connects by the same rule. The log says it in one line: `local run: connecting auth to the emulator at …`.

## Common patterns

### Refresh tray when auth state changes

```js
// In src/integrations/tray/index.js, or anywhere main code reaches omega:
let user = omega.auth.user;

omega.auth.listen((state) => {
  user = state.user;      // the saved account first, then the server's
  omega.tray.refresh();   // re-evaluates dynamic labels
});
```

```js
// In the same file, where `user` is:
tray.item({
  label: () => (user.authenticated ? `Signed in as ${user.email}` : 'Sign in'),
  click: async () => {
    try {
      if (user.authenticated) {
        await omega.auth.signOut();
      } else {
        await omega.auth.signIn();
      }
    } catch (e) {
      omega.logger.error('sign-in or sign-out failed:', e.message);
    }
  },
});
```

### Gate a deep-link route on auth

```js
omega.deepLink.on('user/profile/:id', (ctx) => {
  if (!omega.auth.user.authenticated) {
    omega.auth.signIn().catch((e) => omega.logger.error('sign-in failed:', e.message));
    ctx.handled = true;
    return;
  }
  omega.windows.show('main');
  omega.windows.get('main').webContents.send('navigate', { to: `/profile/${ctx.params.id}` });
});
```

### A window that has main call for it

- A window's own `omega.request()` goes out as the person it shows, or not at all ([client/modules.md](../client/modules.md#whom-a-call-goes-out-as)). Main shows nobody. It calls on its own session, which can be somebody else's by then.
- So the window sends the `uid` of its person along, and main hands it to its call. With somebody else signed in there, nothing is sent and main's call rejects with the code `person-changed`.
- A `code` does not reach a window by itself, so main answers the error as a value ([how](ipc.md#what-a-renderer-hears-of-an-error)). Its message can be shown as it is.

```js
// In the window, as the person presses
const { uid } = omega.auth.user;
const { error } = await omega.desktop.ipc.invoke('notes:create', { text, uid });

// In main
omega.ipc.handle('notes:create', async ({ text, uid }) => {
  try {
    return { note: await omega.request('/notes', { method: 'POST', uid, body: { text } }) };
  } catch (error) {
    return { error: { code: error.code, message: error.message } };
  }
});
```

- omega's own messages need no `uid`.

### Sign-out button in a renderer

```html
<button id="signout">Sign out</button>
<script>
  document.getElementById('signout').addEventListener('click', async () => {
    await omega.auth.signOut();   // goes through main, propagates everywhere
  });
</script>
```

## IPC channels

| Channel | Direction | Payload | Description |
|---|---|---|---|
| `desktop:auth:sync-request` | renderer → main | `{ contextUid }` | "I'm at this UID, are we in sync?" The answer also says whether a sign-in waits (`signInWaiting`). |
| `desktop:auth:sign-out` | renderer → main | (none) | "Sign me (and everyone) out." The window's `omega.auth.signOut()`, and the `.omega-signout` trigger with it; main runs its own. Refused to a page that is neither the app's own nor the website's. |
| `desktop:auth:account-resolved` | renderer → main | `{ uid, document, identity, denied }` | The account this renderer's client follows, at each change; main builds `omega.auth.user` from it (uid-guarded). Never a saved or a stale one. |
| `desktop:auth:sign-in` | renderer → main | (none) | The window's `omega.auth.signIn()`, and the `.omega-signin` trigger with it: main runs its own and answers the address it opened, which holds the one-time value. Refused to the same pages as the sign-out. |
| `desktop:auth:open-account` | renderer → main | (none) | The `.omega-account` trigger: main opens `<getWebsiteUrl()>/account` in the user's browser. |
| `desktop:auth:plan-changed` | main → the windows on the app's own files or the website | `{ document }` | Main landed a new account, from a window's push or its own read. Never sent for a stale one. |
| `desktop:auth:sign-in-waiting` | main → all renderers | `{ waiting }` | A sign-in begins to wait for the person, or waits no more. |
| `desktop:auth:sign-in-with-token` | main → the windows on the app's own files or the website | `{ token }` | "Sign in with this custom token now." |
| `desktop:auth:sign-out` | main → all renderers | `{}` | "Sign out now." |
| `desktop:auth:state-changed` | main → the windows on the app's own files or the website | `{ uid, email, ... } \| null` | Auth state changed. A window of the same person offers its account again. |

- "The windows" are every `BrowserWindow`, and each page in a view that joined them with `omega.ipc.addPage()` ([ipc.md](ipc.md)).

## Testing

### Unit tests (always run)

- `test/main/auth/module.test.js` covers the dispatch logic, the IPC handlers and the sync-request comparison. It also starts main's auth over the real Firebase SDK.
- `test/boot/auth/bridge.test.js` holds a real window and main's own handlers together, and `test/boot/auth/restore.test.js` main's own read with no window: a saved session, a sign-in by link, a backend that does not answer, the renewal date. Both run on the emulators, so they need `firebase` and `java`.
- `test/main/auth/sign-in.test.js` plays every trip of omega's one list, `SIGN_IN_TRIPS` ([devkit](../devkit/index.md#test-modules-srctest)), in the real main process. It holds the server of a development run, the packaged app's own link, and a brand's own `auth/token` route.
- `test/boot/auth/sign-in-launch.test.js` starts the built app again with the answer on its start line, and reads the real `runtime.log` for a token.
- `test/boot/site-window.test.js` holds a window that shows the website.
- None of them opens a browser or asks Google anything: the case gives both answers.
- A case that waits until main has heard a window makes a round trip on another channel, `window.desktop.storage.get()`. A page of another site is refused by the store, so there it is no round trip.

### The real-surface e2e lane (monorepo root)

- The root suite [test/e2e/desktop-auth.serial.test.js](../../test/e2e/desktop-auth.serial.test.js), in root `npm test`, boots a real Electron app, the backend emulator and the playground's real website.
- First a SECOND instance of the app brings a link with a real token that nobody asked for, and nobody is signed in.
- Then the app's window presses "Sign in". A persona signs in at the address that opened, in a real Chrome, and presses "Allow" on `/token`. A second instance brings that answer, `<brand.id>://auth/token`, over the OS-forwarded argv path.
- It then asserts that main AND the renderer both land on the persona, and that a sign-out in main ends both: main's session and `auth.user` drop, and the renderer signs out on the real `desktop:auth:sign-out` broadcast.
- Then "Switch account" in the DEV panel, and another account picked in the website's own DEV tab: main, the window and the panel change to it.
- Offline; it is the lane that proves this whole chain end to end.

### Extended tests (skip without the opt-in)

`test/main/auth/integration.test.js` talks to REAL Firebase, so it is gated behind extended mode (the cross-framework `TEST_EXTENDED_MODE` opt-in; see [test-framework.md](test-framework.md#extended-vs-normal-mode)):

```bash
npx omega test --extended                                   # or: TEST_EXTENDED_MODE=true npx omega test
```

It asks for NO credential of its own. The SIGN-IN proof belongs to [#904](https://github.com/omegajs-dev/omega/issues/904), which signs desktop in as a persona the backend emulator seeds, the same mechanism web and the extension use. Without the opt-in the suite skips cleanly with a reason, so CI stays green.

## Implementation notes

- Firebase app name in main is `omega-auth` (avoids clashes if a consumer's main code also wants its own Firebase instance).
- The session is kept in the vault (above), and each renderer's in its own IndexedDB. The app's store holds the copy of the account and the one-time value of a sign-in that waits, with no token and no key ([storage.md](storage.md#the-keys-main-keeps-for-itself)).
- Custom tokens are NEVER stored. Renderers receive them once via broadcast, sign in, discard. Fresh tokens are minted on demand from `POST /omega/user/token` through main's `omega.request()` (@omega.js/client's `createRequest`, built once on the instance), the same code path as the extension background's token sync.
- `omega.getApiUrl()` returns the dev or prod URL, so the bridge automatically hits the right backend. Available on all three process instances (main / renderer / preload) via the shared `src/utils/url-helpers.js` module, the same code path everywhere. See the Cross-context helpers section of the framework guide ([docs/desktop/index.md](index.md)).
- All sensitive Firebase user fields (`stsTokenManager`, `providerData`, etc.) are stripped before sending over IPC. Only the identity `{uid, email, displayName, photoURL, emailVerified}` and the stored account document cross the bridge.
- That identity always has a name and a picture, by the one rule every surface shares ([docs/client/modules.md § auth.user](../client/modules.md#authuser)), so what main sends the windows is what they show.
