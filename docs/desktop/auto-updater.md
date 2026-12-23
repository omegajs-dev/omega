# Auto-updater

Wraps `electron-updater` with three triggers: startup check, periodic check, and a 30-day max-age gate that force-installs pending updates that have been ignored too long.

## Triggers

| Trigger | When | Behavior |
|---|---|---|
| **Startup check** | `startupDelayMs` after `app.whenReady()` (default 10s) | Non-blocking. Fires once. |
| **Feed check** | Every `feedCheckIntervalMs` (default 1h) | HTTP poll of the release feed; also re-evaluates the 30-day gate each tick. |
| **Idle evaluation** | Every `idleEvalIntervalMs` (default 60s) | Cheap in-process check: install a downloaded update once the user has been idle long enough. |
| **30-day gate** | When a download lands + every feed tick | If a pending update was downloaded ≥ `maxAgeMs` ago (default 30 days), force `quitAndInstall()`. A pending update carried from a prior session keeps its original `downloadedAt`, so the gate trips as soon as the startup check re-downloads it. |
| **Manual check** | `omega.autoUpdater.checkNow()` (main) or `window.desktop.autoUpdater.checkNow()` (renderer) | Same as a periodic check but `userInitiated: true`. |

## State machine

`status.code` is one of:

```
idle             — nothing happening
checking         — checking the feed
available        — feed says an update exists
downloading      — download in progress (status.percent updated)
downloaded       — fully downloaded; ready to install. Also: pendingUpdate.downloadedAt is set in storage.
not-available   — feed says no update
error           — checkForUpdates() or download failed; status.error.message has details
```

## Config (`config/omega.json5`)

```jsonc
autoUpdate: {
  enabled:             true,
  startupDelayMs:      10000,        // 10s after whenReady
  feedCheckIntervalMs: 3600000,      // 1h — release-feed poll cadence (HTTP; also re-checks the 30-day gate)
  idleEvalIntervalMs:  60000,        // 60s — idle-install evaluator cadence (in-process)
  maxAgeMs:            2592000000,   // 30 days; if pendingUpdate is older, force install
  autoDownload:        true,         // electron-updater downloads automatically
}
```

- `autoUpdate: false`, or `enabled: false` in it, turns the updater off: no timer runs, and nothing is checked, downloaded or installed.
- The calls still answer, in main and in a page: `getStatus()` is `idle`, `checkNow()` checks nothing, not even a simulated update, and `installNow()` installs nothing.

## 30-day max-age gate

The problem: if a user keeps their app open for weeks, an update may download but never apply. Eventually their version is dangerously stale (e.g. an unpatched security issue).

The gate:

1. **First download wins.** When `update-downloaded` fires, @omega.js/desktop stores `pendingUpdate = { version, downloadedAt: Date.now() }` to `storage.autoUpdater.pendingUpdate`.
2. **Subsequent downloads do NOT reset the timer.** If a newer update downloads later, `downloadedAt` stays at the original time. (Otherwise the user could keep dodging by triggering re-checks.)
3. **When a download lands + every feed tick**, @omega.js/desktop checks if `Date.now() - downloadedAt >= maxAgeMs`. If yes → `quitAndInstall()`. Force. (At init the artifact isn't re-downloaded yet — the restored `downloadedAt` makes the gate trip the moment the startup check's download completes.)
4. **Cleared on apply.** When the app next launches and `app.getVersion() === pendingUpdate.version`, the flag is cleared automatically (the user successfully restarted into the new version).

This guarantees no app on @omega.js/desktop stays > maxAgeMs days behind a downloaded update — provided `autoDownload` stays on (default): the cross-session gate enforces when the startup check's re-download lands, so with `autoDownload: false` it waits for the next download, whenever the consumer triggers one.

## Idle-aware install (15-min default)

When an update finishes downloading via a background poll (NOT a user-initiated check), @omega.js/desktop does NOT immediately quit-and-install. Two independent timers own the decision: the feed-check timer (`feedCheckIntervalMs`, HTTP, also enforces the 30-day gate) and the idle-eval timer (`idleEvalIntervalMs`, cheap in-process arithmetic) which installs the downloaded update once the user has been idle past the threshold. They were briefly merged into one timer; that hammered the feed at idle-eval cadence and was reverted in 1.3.1.

### Activity signals

Any UI activity bumps `_lastActivityAt = Date.now()`. Built-in signals:

- **Renderer-side** — `mousedown`, `keydown`, `wheel`, `touchstart`, `focus` on `window` (capture phase, debounced to once per 5s in preload; sent to main as IPC `desktop:auto-updater:activity` which routes through `_onActivityIpc → markActive`).
- **Main-side** — `app.on('browser-window-focus')` (covers tray-click-to-show, dock click, alt-tab back, etc.) wired during `_wireActivityHooks()` (idempotent, one-shot per process).

### Decision flow (`_evaluateIdleInstall`)

Runs every periodic tick. Conditions, in order:

- If `state.code !== 'downloaded'` → no-op (nothing to install).
- If `_userInitiated` → no-op (consumer UI owns the install affordance).
- If `_isDevMode()` → no-op (dev simulator's `quitAndInstall` is a no-op anyway).
- If `Date.now() - _lastActivityAt >= IDLE_INSTALL_THRESHOLD_MS` → `installNow()` (app quits + relaunches into the new version).
- Else if `_promptedForVersion !== state.version` → show native dialog ("Restart Now / Later") via `_promptToInstall(version)`, set `_promptedForVersion = version`.
- Else → no-op this tick. Try again next tick.

Constants hardcoded at the top of `src/lib/auto-updater.js`:
- `IDLE_INSTALL_THRESHOLD_MS = 15 * 60 * 1000` — how long the user must be idle.

### User-initiated checks bypass everything

When someone clicks "Check for Updates" in the menu/tray, `checkNow({userInitiated: true})` fires. That flips `_userInitiated = true`, which makes `_evaluateIdleInstall` skip — the consumer's UI is responsible for surfacing the "Restart to Update" affordance. The menu/tray item already does this label-wise via `_menuItemFieldsForState` (label changes to `Restart to Update vX.Y.Z` + enabled).

### `checkNow()` dedup + `_userInitiated` leak fix

`_readyToCheck()` returns true only when `state.code` is `idle | not-available | error`. While mid-flight (`checking | available | downloading | downloaded`), `checkNow()` early-returns without firing a second `electron-updater.checkForUpdates()`. Combined with Electron's `ipcMain.handle` natural per-channel serialization, three rapid clicks on "Check for Updates" produce exactly one underlying check.

Subtle: `_userInitiated` is only flipped AFTER the `_readyToCheck` guard. So a user click that hits the dedup path doesn't accidentally mutate the flag and turn off the idle-install path for an in-flight background download. (Pre-1.2.39 had this bug.)

### Consumer hook: `markActive()`

Consumers can force-bump the activity timestamp from anywhere:

```js
omega.autoUpdater.markActive();
```

Call this from app-specific signals the framework can't see — e.g. just received an auth event, finished a long renderer task, finished a backend sync. Use sparingly; the built-in renderer mouse/keyboard/focus signals cover almost everything.

### Why 15 minutes?

Long enough that an actively-used app won't surprise-quit mid-task. Short enough that a user who minimizes the app and walks to lunch comes back to the new version. Tune `IDLE_INSTALL_THRESHOLD_MS` if your app's usage pattern is different.

### Implementation notes

- `_promptedForVersion` tracks the version we've already shown the dialog for. Reset on `shutdown()`. If a *newer* update downloads later, the version flips and the prompt fires again (different version).
- The first `_evaluateIdleInstall` after a download lands waits up to one tick (default 60s) before any prompt or install — gives an active user a small grace window to reach a natural pause before the dialog appears.
- The 30-day gate firing short-circuits idle eval: `_feedCheckTick` returns after `_enforceMaxAgeGate()` returns true, since the install is already in flight.

### Test mode behavior

When `omega.isTesting() === true` (the one input: `OMEGA_ENVIRONMENT=testing`), the auto-updater swaps in test-friendly defaults so a real download → idle wait → install can complete in seconds instead of minutes:

- **Idle threshold**: `IDLE_INSTALL_THRESHOLD_MS_TESTING = 3000ms` (3 sec) instead of 15 min.
- **Both timers**: `IDLE_TICK_MS_TESTING = 500ms` replaces `feedCheckIntervalMs` and `idleEvalIntervalMs`.
- **`_promptToInstall` short-circuits** before invoking `dialog.showMessageBox`. The native dialog is modal + blocking + would pop a window the test process can't dismiss programmatically. In test mode the prompt logs `[testing] _promptToInstall(...) — skipped native dialog.` and returns. Tests that want to assert prompt behavior override `_promptToInstall` per-test (see `auto-updater.test.js`).

This lets the framework's own integration tests drive the full sequence (`OMEGA_DEV_UPDATE=available` → state machine → 500ms tick → 3s idle threshold elapses → stubbed `installNow` fires) in ~5s. Consumers running their own tests should name `OMEGA_ENVIRONMENT=testing` to inherit the same defaults.

## Menu integration

@omega.js/desktop's default menu template includes a "Check for Updates..." item with id `desktop:check-for-updates`. The auto-updater listens to its own status changes and updates the item's label + enabled state, VS Code-style:

| State | Label | Enabled |
|---|---|---|
| `idle` / `error` | Check for Updates... | yes |
| `checking` | Checking for Updates... | no |
| `available` | Downloading Update v{version}... | no |
| `downloading` | Downloading Update ({percent}%) | no |
| `downloaded` | Restart to Update v{version} | yes (clicks `installNow()`) |
| `not-available` | You're up to date | yes |

Click handler defaults to `checkNow()` when not yet downloaded; `installNow()` when downloaded.

Consumers can find / move / remove the item via `omega.menu.findItem('desktop:check-for-updates')` etc.: see [docs/desktop/menu.md](menu.md).

## Renderer surface

Preload exposes `window.desktop.autoUpdater`:

```js
// Get current state
const status = await window.desktop.autoUpdater.getStatus();
// → { code, version, percent, error, downloadedAt, lastCheckedAt }

// Subscribe to updates
const unsubscribe = window.desktop.autoUpdater.onStatus((status) => {
  console.log('update status →', status.code, status.version, status.percent);
});

// User-initiated check (e.g. "Check for updates" menu item)
await window.desktop.autoUpdater.checkNow();

// User-initiated install (after status === 'downloaded')
await window.desktop.autoUpdater.installNow();
```

Status is also broadcast on the IPC channel `desktop:auto-updater:status` after every state transition.

## Dev simulation

Without a real update server you can validate the entire flow via env vars:

```bash
# Simulate "update available" — full cascade through downloading → downloaded
OMEGA_DEV_UPDATE=available npm start

# Simulate "no update available" — lands in not-available
OMEGA_DEV_UPDATE=unavailable npm start

# Simulate a feed failure — lands in error
OMEGA_DEV_UPDATE=error npm start
```

In dev simulation mode, `quitAndInstall()` is a no-op (no actual restart) so you can step through the dialog flow without the app exiting.

The simulated download is memory-only: it never writes the `pendingUpdate` storage record, and the reconciler discards a stored one carrying the simulator's reserved `999.0.0` version, so a QA pass can never leave a fake timestamp behind for the 30-day gate to force-install the next real update on.

### The menu trigger

Relaunching once per scenario is a slow way to walk three outcomes, so the default menu carries the same cascade on demand. In development, **View → Developer → Simulate update** lists one item per scenario:

| Item | ID | Outcome |
|---|---|---|
| Update available | `view/developer/simulate-update/available` | full cascade through downloading → downloaded |
| No update available | `view/developer/simulate-update/unavailable` | lands in `not-available` |
| Update error | `view/developer/simulate-update/error` | lands in `error` |

Each item calls `omega.autoUpdater.simulate(scenario)`, which is callable from anywhere in main:

```js
await omega.autoUpdater.simulate('available');
```

Rules of the road:

- It throws with `scenario required` when called with no argument, and on an unknown scenario (`available`, `unavailable`, `error` are the whole set, shared with the env var).
- It **refuses in a packaged production build** unless that build was launched with `OMEGA_DEV_UPDATE` set. Same doctrine as `_isSimulating()`: a QA build may simulate, a shipped one may not be talked into faking an update it cannot deliver.
- It **refuses while a cascade is still running** (one simulation at a time). A second call would reset the state machine underneath the first and then lose its own scenario, so it throws instead of quietly doing nothing.
- It resolves with the status once the cascade is running (like `checkNow()`); the terminal state arrives over the usual `desktop:auto-updater:status` broadcast a few hundred ms later.
- The first call swaps the real `electron-updater` instance out for the synthetic one and **leaves it swapped for the rest of the session**. Swapping back is not safe: the cascade is fire-and-forget, and the real library's listeners are still attached to its singleton, so a feed check landing mid-cascade would overwrite the synthetic states. Relaunch to get the real updater back.

### The session latch

Because the synthetic library stays wired, every LATER trigger drives it too: the hourly feed-check tick calls `checkForUpdates()` with no scenario, the simulator falls back to `available`, and the state machine lands on a fake `downloaded v999.0.0`. So the first `simulate()` also latches the process into simulation mode, and `_isSimulating()` reads:

```js
!!updaterEnv.OMEGA_DEV_UPDATE || _devSimulationSession   // updaterEnv: initialize(omega, { env }), default process.env
```

That latch is what keeps a synthetic update out of the real install path. Every existing guard is written against `_isSimulating()`, so with it set:

- `_evaluateIdleInstall()` bails, so no native "restart to update" prompt fires for an update that does not exist.
- `installNow()` bails before `omega._allowQuit = true` and `quitAndInstall()`.

Without the latch, a plain dev session (env var unset) that clicked the menu once would hit all of the above on the next tick. The latch clears on `shutdown()`, not on cascade completion: a session that has simulated stays a simulated session until relaunch, which is the same statement as leaving the library swapped.

The submenu is dev-only (same gate as `view/developer/toggle-devtools`) and is an ordinary menu item, so `omega.menu.remove('view/developer/simulate-update')` drops it like any other.

## Production: how electron-updater finds the feed

`electron-updater` reads the `publish` block from the embedded `app-update.yml` (baked into the `.app` / `.exe` at build time by electron-builder). @omega.js/desktop's `gulp/build-config` injects `publish` from the config alone (`publishConfig`, on @omega.js/config's `releasesRepo`) into `dist/electron-builder.yml` before packaging, so the published `app-update.yml` points at:

```
provider: github
owner:    <repo.owner>
repo:     `${brand.id}-releases`
releaseType: release
```

So your private app repo and your public release repo are completely decoupled — the bundled binary knows where to look for updates. The address is never guessed from a git remote ([#799](https://github.com/omegajs-dev/omega/issues/799)): this feed URL is polled by every installed copy forever, and inside a brand monorepo the remote is the repo the brand is NESTED in.

## Failure modes

- **Built with [releases off](releasing.md#with-releases-off)** → the app holds no `app-update.yml`, so the updater has no feed and its check ends in `error`. A brand with releases off sets `autoUpdate: false` too.
- **Update repo isn't public** → `electron-updater` gets 404 or 401 against a private repo. Fix: ensure the releases repo (`<repo.owner>/<brand.id>-releases`) is public; `omega deploy`'s precheck creates it that way.
- **Token rotates / expires for `releases` repo** — `electron-updater` doesn't authenticate downloads (anonymous public reads). So tokens don't apply on the consumer side.
- **`app-update.yml` missing in the packaged app** → look at the build log for `electron-builder`'s "creating updates yml" line. If it's skipped, `dist/electron-builder.yml` holds `publish: null`: releases are off, or the releases repo has no address.
- **`error` status with code `ERR_UPDATER_CHANNEL_FILE_NOT_FOUND`** → there's no `latest-mac.yml` (or `latest.yml` / `latest-linux.yml`) on the release feed. Run a release first.

## Tests

- `test/main/updates/auto-updater.test.js`: state machine, dev simulation (env var + `simulate()` per scenario, argument validation, production refusal, the session latch keeping a simulated download out of the real install path, re-entrancy refusal, `shutdown()` clearing the latch, neither trigger writing the `pendingUpdate` key), a printed updater never showing the env it reads, 30-day gate (first-download-wins, force install at age, fresh updates ignored), pendingUpdate clear on version match, IPC handler registration, `enabled=false` skip.
