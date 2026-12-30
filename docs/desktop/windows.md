# Windows

- **Lazy named-window registry.** @omega.js/desktop does NOT auto-create any window. Your `main.js` calls `omega.windows.create('main', { show: !startup.isLaunchHidden() })` from inside `omega.initialize().then(() => { ... })`.
- Always create `main`: its presence in the registry is what lets omega bring it up when the user asks for the app (below). In hidden launches, pass `show: false` to keep the window invisible until then.
- Use the registry for the common case (named, persistent, integrated windows). For one-off windows (a toast, a print preview), use `new BrowserWindow()` directly, `window-manager` doesn't get in the way.

## Re-surface on user re-launch

- When the user asks for the running app, omega brings `main` up, with nothing to wire. A dock click on macOS (`activate`), a second launch on Windows and Linux (`second-instance`) and a link of the app on every system ([deep-link.md](deep-link.md#the-main-window)) all go through one call:

```js
omega.windows.surfaceMain('my reason');   // the reason is for the log
```

- It shows and focuses `main`, from hidden or minimized. It never makes the window. One that has not drawn its page yet comes up once it has.
- With no `main` in the registry it logs one line and does nothing, so consumers who genuinely never want a window can omit `windows.create('main', ...)`.
- The canonical pattern (`windows.create('main', { show: !isLaunchHidden() })`) gives CleanMyMac-style behavior: tray-only at login, full window when the user manually opens the app.

## API

```js
await omega.windows.create('main', overrides?)        // canonical entry point
await omega.windows.createNamed('main', mgr, opts?)   // identical; .create() is sugar
omega.windows.get('main')                              // BrowserWindow | null
omega.windows.show('main')                             // show + focus + auto app.dock.show()
omega.windows.surfaceMain(reason)                      // the user asked for the app: bring main up, minimized too
omega.windows.hide('main')
omega.windows.close('main')                            // force-close (bypasses hideOnClose)
omega.windows.list()                                   // string[] of currently-open names
```

`create()` is single-instance: a second call with the same name returns the existing window and focuses it (no double-create).

## Defaults

No JSON config required. @omega.js/desktop bakes in sensible defaults so `omega.windows.create('main')` "just works":

| Window | Defaults |
|---|---|
| `main`         | `{ width: 1024, height: 720, hideOnClose: true,  view: 'main' }` |
| any other name | `{ width: 800,  height: 600, hideOnClose: false, view: name   }` |

Override at the call site:

```js
omega.windows.create('main',     { width: 1280, height: 800 });
omega.windows.create('settings', { width: 600,  height: 480 });
```

## Config (optional)

If you want to override defaults persistently (without typing them at every `create()` call), add a `windows:` block to `config/omega.json5`:

```jsonc
"windows": {
  "main": { "width": 1280, "height": 800 }
}
```

Merge order: **framework defaults < JSON config < call-site overrides**, by the one merge rule ([docs/shared/config.md](../shared/config.md#merge-rules)): a level changes only the keys it names, at any depth, so a call with `trafficLightPosition: { y: 40 }` keeps the configured `x`. An option passed as `undefined` reads as the level below.

Per-window keys:

| Key | Default (main) | Default (other) | Description |
|---|---|---|---|
| `view` | `main` | `<name>` | Folder under `src/views/`. Loads `dist/views/<view>/index.html`. |
| `width` / `height` | 1024 / 720 | 800 / 600 | Initial size (overridden by saved bounds if `persistBounds: true`). |
| `x` / `y` | unset | unset | Initial position, used only when both are set. Unset, the OS centers the window. Saved bounds win when `persistBounds` is on. |
| `minWidth` / `minHeight` | 400 / 300 | 400 / 300 | |
| `show` | `true` | `true` | Auto-show on `ready-to-show`. `false` keeps the window hidden until `omega.windows.show()`. |
| `hideOnClose` | `true` | `false` | Discord-style: X click hides instead of closes. See "Hide-on-close" below. |
| `title` | `app.productName` | `app.productName` | Window title. |
| `backgroundColor` | `#ffffff` | `#ffffff` | Background color before the page loads. |
| `persistBounds` | `true` | `true` | Remember position+size across launches (see below). |
| `skipTaskbar` | `false` | `false` | Suppress taskbar/dock entry for THIS window. |
| `titleBar` | `'inset'` | `'inset'` | `'inset'` (mac/win native overlay, the omega strip drawn) or `'native'` (full system frame, no omega strip). Any other word fails the window's creation by name. |
| `titleBarOverlay` | see description | see description | Windows only: `{ color, symbolColor, height }`, merged over the defaults: the window's `backgroundColor` (else `#ffffff`), `#000000` and 36. Naming one key keeps the other two. |
| `trafficLightPosition` | OS inset default | OS inset default | macOS only: `{ x, y }` custom position for the traffic lights (e.g. to center them inside a floating chrome panel). Only applies in `'inset'` mode. |

## Inset titlebar (default)

@omega.js/desktop ships an inset titlebar by default — the OS draws all the window controls and @omega.js/desktop adds a draggable strip in the page template:

| Platform | Behavior |
|---|---|
| **macOS** | `titleBarStyle: 'hiddenInset'` — traffic lights inset into the chrome region. Reposition them via `config.windows.<name>.trafficLightPosition = { x, y }` (e.g. when the app draws a floating chrome panel and the lights should sit inside it). |
| **Windows** | `titleBarStyle: 'hidden'` + `titleBarOverlay: { color, symbolColor, height: 36 }` — native min/max/close buttons drawn by the OS |
| **Linux** | Native frame (full system title bar) |

The page template (`<em>/src/config/page-template.html`, framework-internal, not consumer-overrideable) ships an `.omega-titlebar` strip with `__drag` and `__title` children.

- Desktop's own core stylesheet styles it on every theme: `src/assets/css/core/_titlebar.scss`, loaded by the desktop entry (`omega-desktop.scss`) beside `core/_initialize`, never by a web theme.
- The strip is `$omega-titlebar-height` tall (`36px !default`, the Windows overlay height the window manager sets).
- `.omega-titlebar__drag` covers the whole strip with `-webkit-app-region: drag`; `.omega-titlebar__title` sits above it with pointer events off, so a drag on the title still moves the window.
- omega's own notice (`omega.utilities.showNotification()`) lies over the strip and is `no-drag`, so its close button can be pressed there. Something of a brand's own over the strip needs the same.

- Per-platform spacing keys off `html[data-platform]` (set by @omega.js/client during init):
  - **mac** → `padding-left: 70px` (clear the traffic lights)
  - **windows** → `padding-right: 140px` (clear the native overlay)
  - **linux** → `display: none` (native frame draws title bar)

- The page reads its window's mode off `html[data-title-bar]` (`inset` or `native`): the window manager hands the page an `--omega-title-bar=<mode>` switch (`src/lib/_title-bar.js`, the one home of the mode words), and the preload stamps the attribute at `DOMContentLoaded`. A page with no switch (a consumer's own `WebContentsView`, a raw `BrowserWindow`) gets none.

Override per-window via `config.windows.<name>.titleBar = 'native'` to opt out and get a full system frame on every platform: the window's page draws no omega strip (`html[data-title-bar="native"] .omega-titlebar` is `display: none`). Any other word is refused before the window exists: `windows.<name>.titleBar is "<word>": it is 'inset' or 'native'`.

## Hide-on-close (Discord-style)

The `main` window's X button **hides instead of closes** by default. Real quit only via:

- `Cmd+Q` (macOS standard `role: 'quit'` accelerator)
- Menu Quit (`main/quit` on mac, `file/quit` on win/linux)
- Menu Relaunch (`main/relaunch`), and `omega.relaunch()`
- Tray Quit (`quit` item)
- Auto-updater install (`autoUpdater.installNow()`)
- Programmatic `omega.quit()`

The window-manager close handler checks three flags before deciding to swallow vs let through:

| Flag | Set by | Means |
|---|---|---|
| `omega._allowQuit` | `omega.quit({ force: true })`, `autoUpdater.installNow()` | Programmatic force: let the close go through. |
| `omega._isQuitting` | `app.on('before-quit')` (every quit path Electron knows about) | App is quitting: let close events flow naturally. |
| `win._emForceClose` | `omega.windows.close(name)` | Per-window override. |

Other named windows default to `hideOnClose: false` (X actually closes). Override per window via config or call-site overrides.

## A form somebody typed in

- **A window asks before it goes with a form half filled in**: "Leave without saving?", with "Stay" and "Leave". "Stay" is the default, and Escape means it too. The form manager's `warnOnUnsavedChanges` says which forms ask, and it is on by default ([client/modules.md](../client/modules.md#forms-form-managerjs-field-errorjs-form-focusjs-file-acceptjs-form-secretsjs-form-fieldsjs)).
- The question comes when the window is closed, when the app quits or relaunches, and when the page is reloaded or goes to another page.
- **A quit asks before the first window closes**, one question for each window with typed text. The first "Stay" ends it, and every window and every text is as it was.
  - A window that is hidden or minimized is brought up to be asked about.
  - `before-quit` comes again when the quit goes on, so it can come several times for one quit ([restart-manager.md](restart-manager.md#lifecycle-what-this-lib-does)).
- **"Stay" calls off what it came from**: the quit, a relaunch or `omega.windows.close(name)`.
  - The X of a window that hides on close hides it again after that.
  - The next quit does not start the app again.
- A page hears `beforeunload` for a quit that is then called off, as in a browser. Tidy nothing up there.
- A `main` window that hides on its X keeps its page and its text, and asks nothing. Neither does a form nobody touched, or one that was sent.
- **A forced quit asks nobody**, and typed text goes: `omega.quit({ force: true })`, `omega.relaunch({ force: true })`, and the install of a downloaded update. A relaunch with an update downloaded is such an install.
- A test run that keeps its windows out of sight asks nobody either.
- Only a window made by `omega.windows.create()` asks. One you make with `new BrowserWindow()` answers Electron's `will-prevent-unload` itself, or it stays open and says nothing.

## Bounds persistence

Every named window's position and size persist to storage on resize / move / maximize / unmaximize / fullscreen-enter / fullscreen-leave / close. Restored on next `create()`.

- Storage key: `windows.<name>.bounds`
- Saves debounced 250ms; close flushes synchronously.
- Off-screen detection: if a saved position has less than 100×50px overlap with any current display's `workArea`, position is dropped (size kept). Handles "monitor unplugged" gracefully.
- Maximized / fullscreen state is stored separately and restored via `win.maximize()` / `win.setFullScreen(true)`.
- Sanity floor: saved entries with `width < 100` or `height < 100` are ignored.
- Opt out per-window: `persistBounds: false`.

## macOS dock auto-show

When `LSUIElement: true` is baked at build time (`startup.mode: 'hidden'`), the app launches with **no dock icon, no Cmd+Tab, no taskbar**. The first time `omega.windows.create()` or `omega.windows.show()` runs, @omega.js/desktop calls `app.dock.show()` automatically: the dock icon appears alongside the window.

**And the inverse**: for `startup.mode: 'hidden'` apps, when the LAST visible named window hides (hide-on-close X, `windows.hide()`, any consumer `win.hide()`), @omega.js/desktop calls `app.dock.hide()` again: the app returns to its fully-invisible posture, dock and UI appearing and vanishing together. Normal-mode apps keep their dock icon for life; quit paths are untouched (`omega._isQuitting` guard).

This means agent / menubar apps can stay completely invisible until the user explicitly asks for UI:

```js
omega.initialize().then(() => {
  // Don't call windows.create() here — app stays invisible.
  // Surface UI later when something warrants it:
  omega.tray.update('open', { click: () => omega.windows.create('main') });
});
```

## Auto-attach context-menu

Every window created via `omega.windows.create()` is automatically wired up with the consumer's `src/integrations/context-menu/index.js` (see [context-menu.md](context-menu.md)). Idempotent per webContents (uses a WeakSet). For windows you create directly with `new BrowserWindow()`, call `omega.contextMenu.attach(win.webContents)` manually.

## Auto-attach outside-link guard

- Every window created via `omega.windows.create()` also carries the outside-link guard (`src/lib/_external-links.js`), so an outside site never loads in it:
  - `window.open` and a `target="_blank"` link open no app window; an `http`/`https` address goes to the system browser.
  - A plain outside link leaves the window on its own view and sends the address to the system browser.
  - A `mailto:` link, either way, goes to the mail app; any other address opens nothing.
- **A window that shows the brand's website may move on within it.** A link there to another site opens in the system browser, and so does a redirect of the website's server to another site.
  - The window follows the app's session: a sign-in or a sign-out in the app reaches the website in it ([auth.md](auth.md#a-window-that-shows-the-website)).
- A window you create directly with `new BrowserWindow()`, or a `WebContentsView`, gets no guard. The rule lives in [index.md](index.md#file-conventions) (the outside-link bullet).

## Testing mode: stealth surfacing

When `omega.isTesting()` (i.e. under `npx omega test`), every surfacing path in this lib (`ready-to-show`, `windows.show()`, the create-dedup focus) goes **stealth** instead of `win.show()`: `_surface()` applies the shared recipe from `src/utils/stealth-window.js` and surfaces via `showInactive()`, with no `win.focus()`/dock surfacing. **The full stealth story lives in [test-framework.md](test-framework.md) (SSOT)**: the recipe and why it's not `hide()`/`minimize()`, the raw-window `browser-window-created` hook, `webContents.focus()` suppression, macOS app-level activation suppression, and the **`OMEGA_TEST_SHOW=1`** opt-out. Covered by `test/main/windows/stealth.test.js`.

## Platform behavior

- `window-all-closed` → `omega.quit()` on Windows/Linux only, so a last window closed inside a `second-instance` handler still waits for the forwarding duplicate to exit ([deep-link.md](deep-link.md#quitting-from-a-second-instance-handler)). macOS apps are sticky (stay running with no windows).
- All event listeners (`close` / `closed` / `resize` / `move` / `ready-to-show` / etc.) are attached **before** `await loadFile()` resolves, so the window is fully observable the moment it lands in the registry.
