# Deep Links

- `omega.deepLink.on()` hands your app each link that opens it, such as `mybrand://user/profile/42`, whatever system it runs on and whether it was closed or open.
- **The API, the patterns, the `ctx`, the order of the routes and the wait are the same on every target**: [docs/client/deep-link.md](../client/deep-link.md). This page holds what is the desktop's own: how a link gets in, the window, the link types, the single-instance lock.

```js
omega.deepLink.on('user/profile/:id', (ctx) => {
  omega.windows.get('main').webContents.send('navigate', { to: `/profile/${ctx.params.id}` });
});
```

- Add your routes in the `.then()` of `omega.initialize()`. A link that opened the app waits for them.
- It waits for the account too, `omega.auth.settled`: a route finds the person signed in, with their plan. The app itself starts and opens its window meanwhile. With a backend that does not answer the link waits ten seconds at most ([auth.md](auth.md#the-account-in-main)).

## How a link gets in

| System | The app is closed | The app is open |
|---|---|---|
| macOS | `app.on('open-url')` | the same |
| Windows, Linux | the link is on the app's own start line (`process.argv`) | the system starts a second copy with the link on its start line, and Electron tells the first one with `second-instance` |
| A development or test run | none: no system knows a development app | `omega.deepLink.dispatch(url)` |

- omega listens from the moment `require('@omega.js/desktop/main')` runs, ahead of every listener of the brand. So a link that comes before `omega.initialize()`, or while the app still starts, is held and not lost.
- On a start line omega looks from the end, where a system puts the link, for a link of the app's own types.
- `ctx.argv` and `ctx.cwd` are those of the launch that brought the link: a second launch's own, not the running app's.
- A Linux AppImage gets no links. It installs nothing, so the computer never learns its link type.

## The main window

- A link brings the main window up, from hidden or minimized, whatever road it came by. A second launch without a link and a click on the dock icon do the same, through `omega.windows.surfaceMain(reason)` ([windows.md](windows.md#re-surface-on-user-re-launch)).
- A link that opens a closed app brings the window up when a route takes it, in a hidden start too.
- `dispatch()` shows no window: the code that called it does.

## A relaunch opens no link again

- `omega.relaunch()` and the menu's Relaunch start the app with the same arguments, but without the app's own links. So a link that started the app opens once.
- `electron.app.relaunch()` in code of your own keeps the whole start line, the link included, and starts the app again even after a quit that was called off. Call `omega.relaunch()`.

## The link types

- The app's own type is `brand.id`, with nothing to set. A brand adds more under `protocols` ([installer-options.md](installer-options.md#file-associations--custom-protocols-uncommon)).

| System | Who tells the system about them |
|---|---|
| macOS | the package lists every type in the app's `Info.plist`, and the app claims its own type when it starts |
| Linux `deb` and `snap` | the package lists every type in the `.desktop` file it installs, and the app claims its own type when it starts |
| Windows | the installer takes no such list, so the app writes every type into the registry each time it starts |

- On macOS and Linux the app never claims an extra type by itself: claiming `mailto` would take it from the mail app the person uses.
- An extra type may be one without `//`, such as `mailto:ada@example.com`. Its route is what follows the colon.
- Only a production app claims anything (`omega.isProduction()`), so a development or test run never takes a link type on your machine. Try your routes there with `omega.deepLink.dispatch(url)`.

## Built-in routes

@omega.js/desktop ships with handlers for common patterns. They run AFTER your own, so you can shadow any of them by registering a handler at the same pattern.

| Route | Default behavior |
|---|---|
| `auth/token` | Hands the whole address to `omega.auth.finishSignIn(ctx.url)`, which signs in only with the answer of a sign-in the app started ([auth.md](auth.md#signing-in)). In a development or test run the app's own local server brings the same link in |
| `app/show` | `omega.windows.show(query.window || 'main')` |
| `app/quit` | `omega.quit()`, so a warm-start link waits for its forwarding duplicate to exit (see Single-instance behavior) |

### Overriding a built-in

- Add your own route for the same pattern and set `ctx.handled = true` where omega's should not run. It works for the link that opened a closed app too.

```js
omega.deepLink.on('app/show', (ctx) => {
  if (ctx.query.window === 'admin' && !omega.auth.user.roles.admin) {
    ctx.handled = true;   // omega's own app/show does not run
  }
});
```

- A route of your own at `auth/token` that sets `handled` takes the sign-in over. To let omega finish it all the same, hand it the address: `await omega.auth.finishSignIn(ctx.url)`.

## Common patterns

### Route to a window + send IPC

```js
omega.deepLink.on('user/profile/:id', (ctx) => {
  omega.windows.show('main');
  omega.windows.get('main').webContents.send('navigate', {
    to: `/profile/${ctx.params.id}`,
  });
});
```

### Catch-all logger

- Log the route, never `ctx.url`: what follows a link's `?` can be a secret.

```js
omega.deepLink.on('*', (ctx) => {
  omega.logger.warn(`Unrouted deep link: ${ctx.route}`);
});
```

### Was the app opened by a link?

```js
omega.initialize().then(() => {
  if (omega.appState.launchedFromDeepLink()) {
    // a link started this launch, before any of your routes has it
  }
});
```

- It answers true for a link of the app's own that came in before the app was ready, by any road. `omega.deepLink.getColdStartUrl()` is that link.
- With `appState.isFirstLaunch()` it tells a first launch from a link, such as an onboarding page of your website.

### Manually dispatching (e.g. from a tray click)

```js
tray.item({
  label: 'Open Profile',
  click: () => omega.deepLink.dispatch('myapp://user/profile/me'),
});
```

## Single-instance behavior

- @omega.js/desktop takes the OS-level single-instance lock in `protocol.initialize()` ([boot-sequence.md](boot-sequence.md)). If another copy of the app is already running:
  1. The new instance loses the lock.
  2. The OS forwards its argv to the original instance.
  3. The new instance's `omega.initialize()` halts (`protocol.hasSingleInstanceLock() === false`): the duplicate quits and its promise never settles.
  4. The original instance's `app.on('second-instance')` fires with the Chromium-processed argv as its second argument AND the duplicate's real argv as its fourth, `additionalData`. @omega.js/desktop passes `{ argv, cwd, pid }` to `app.requestSingleInstanceLock()` for you.
  5. omega's own listener runs first: `lib/deep-link.js` prepends it when the main module loads, so it is ahead of every brand listener, one registered before `require('@omega.js/desktop/main')` included.
  6. It brings the main window up and takes the link out of that argv. A second launch that comes while the first still starts is kept whole until the config is read, and searched then.

### Quitting from a `second-instance` handler

- A brand quits through `omega.quit()` (or `omega.relaunch()`), never `app.quit()`. Every `second-instance` event names its duplicate's pid to the framework. While a named duplicate is alive, these are held until it has exited, then quit: `omega.quit()`, `omega.relaunch()`, the `app/quit` route and the Windows/Linux `window-all-closed` quit.
- **Why**: the duplicate waits on a handshake with the holder before it learns it lost the lock. A holder that exits first leaves the duplicate to take the lock as if it were a first launch, so the forwarded launch never exits.
- Held, the quit logs `quit held until the forwarded launch exits (pid <n>)`.
- The hold has a fixed limit of 5 seconds (no config key). A duplicate still alive then gets `quit held 5 s and the forwarded launch has not exited (pid <n>); quitting anyway`, and the app quits.
- With no named duplicate alive, `omega.quit()` quits at once.

```js
app.on('second-instance', (event, argv, cwd, additionalData) => {
  if (lastNotificationEnded(additionalData.argv)) omega.quit();   // waits for the duplicate, then quits
});
```

- The holder records its pid in `single-instance-holder.pid` in the userData folder. A launch that finds a live holder there was launched to forward. When it takes the lock instead, it logs `single-instance lock taken over from a holder that exited (pid <n>)` and boots as the new holder.
- Every boot is also under the boot guard, so a takeover whose boot stalls ends by name instead of holding the lock in silence ([boot-sequence.md](boot-sequence.md#boot-guard)).
- Reading the duplicate's own flags (a CLI-shaped app, a `--open <file>` handler) means reading that fourth argument:

```js
app.on('second-instance', (event, argv, cwd, additionalData) => additionalData.argv);
```

- Never parse the event's own `argv` for flags: Chromium re-serializes it (switches first, its own spliced in, the values detached at the end), so a `--message two` launch arrives with the value detached from the flag. On Windows it also writes the flag names in small letters.

### Turning the lock off

- `targets.desktop.protocol.singleInstance: false` turns the lock off (unset reads as true). `protocol.initialize()` then never requests it and logs `single-instance lock off by config`. `hasSingleInstanceLock()` answers true, so no launch quits as a duplicate.
- It is for a CLI-shaped app whose every launch is its own short process (a notifier that shows one banner and exits), where a stuck running copy would otherwise swallow every later launch.
- What it gives up: `second-instance` never fires, so on Windows and Linux a second launch's argv and its link reach the new process, never the running copy.
- The lock's other job is yours too: two live copies share the app store, any local servers and the restart-manager registration, so keep the process short.
- Boots append to `runtime.log` instead of emptying it, and every line carries `[pid <n>]` ([logging.md](logging.md)).

## Testing

```js
omega.deepLink.dispatch('myapp://user/profile/42');
// Once the app is ready, its routes run at once, with ctx.source 'manual'
```

- `test/boot/launch/link-launch.test.js` plays omega's own list of trips into the built app: over `open-url`, and over real launches with the link on their start line ([test-boot-layer.md](test-boot-layer.md)).
- `test/main/links/deep-link.test.js` holds omega's own routes, the window, and what a second launch brings. The patterns, the order and the wait are the client's suite, `packages/client/test/runtime/links/deep-link.test.js`.

## Implementation notes

- `lib/protocol.js` owns the single-instance lock and the link types. `lib/deep-link.js` owns the roads, the window and omega's own routes. What happens to a link after that is @omega.js/client's `createDeepLink()`.
- The package's list of types is `protocols` in the generated electron-builder config, which `gulp/tasks/build-config.js` writes for every app: `brand.id` first, then the brand's own.
- On Windows and Linux the app claims a type with `app.setAsDefaultProtocolClient(scheme, process.execPath, [process.cwd()])`, so an `app.exe scheme://...` start hands its argv on.
