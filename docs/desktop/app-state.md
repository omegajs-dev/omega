# App State

Storage-backed launch flags + crash sentinel. Tells you *whether* this is the first launch ever, *how many* times the app has launched, *whether* the previous run crashed, and *whether* the version changed.

## Public API on `omega.appState`

```js
omega.appState.isFirstLaunch()         // boolean: true ONLY on the very first boot
omega.appState.getLaunchCount()        // number: total successful launches (including this one)
omega.appState.getInstalledAt()        // Date: first ever launch timestamp
omega.appState.getLastLaunchAt()       // Date | null: previous launch (null on first)
omega.appState.getLastQuitAt()         // Date | null: previous graceful quit; null if it crashed
omega.appState.recoveredFromCrash()    // boolean: previous run did not exit cleanly

omega.appState.getVersion()            // string | null: package version of this launch
omega.appState.getPreviousVersion()    // string | null: version before this launch
omega.appState.wasUpgraded()           // boolean: true if THIS launch's version differs from the prior

omega.appState.launchedAtLogin()       // boolean: OS booted us via openAtLogin
omega.appState.launchedFromDeepLink()  // boolean: a link of the app's own came in before the app was ready

omega.appState.reset()                 // wipe persisted state (test helper / factory-reset command)
```

## Storage shape (key `appState`)

```js
{
  installedAt:     1700000000000,    // first ever boot timestamp (ms epoch)
  launchCount:     42,
  lastLaunchAt:    1700000123456,    // THIS launch's timestamp; previous launch's value exposed via getLastLaunchAt()
  lastQuitAt:      null,             // null while running; set on graceful quit; the previous launch's value exposed via getLastQuitAt()
  version:         '1.2.3',
  previousVersion: '1.2.2',          // preserved across no-change launches (see "Upgrade detection")
  sentinel:        true              // true while running, cleared on graceful quit
}
```

- `getLastLaunchAt()` and `getLastQuitAt()` answer the previous launch's times as this launch found them, kept in the snapshot it loaded (`_previousLaunchAt`, `_previousQuitAt`), so they hold for the whole run. A previous run that crashed, and a first launch, have no quit time.
- App state is the one home of the launch count, the install date and these times. [Usage](usage.md) reads them: `omega.usage.opens()` is `getLaunchCount()`, `omega.usage.installedAt()` is `getInstalledAt()` as ISO text, and the last session's hours come from the two times above.

## Crash detection

- On every boot, `appState.initialize()` reads the previous `sentinel` and `lastQuitAt` values BEFORE overwriting them.
- If `sentinel === true` AND `lastQuitAt === null`, the previous run never made it to `will-quit`, so it crashed. `recoveredFromCrash()` returns `true` for this launch only.
- First launch is exempt (no prior state to compare).
- Graceful-quit cleanup is wired up via `app.on('will-quit')` alone, which every quit that happens reaches. It clears the sentinel and writes `lastQuitAt`.
  - A quit called off at a window does not reach it, so the app that runs on keeps its sentinel.
  - A shutdown of Windows sends neither quit event, so the next launch reads as recovered from a crash.

## Upgrade detection

`wasUpgraded()` is true **only** if THIS launch's version differs from the prior launch's version. Subsequent launches at the same version return `false`, but `getPreviousVersion()` keeps returning the historical value so you can show a "what's new" UI on the second launch too.

```js
// install 1.0.0
appState.wasUpgraded()        // false (first launch)
appState.getPreviousVersion() // null

// upgrade to 1.0.1, launch again
appState.wasUpgraded()        // true
appState.getPreviousVersion() // '1.0.0'

// launch again at 1.0.1, no change
appState.wasUpgraded()        // false
appState.getPreviousVersion() // '1.0.0' (preserved — useful for "what's new" UIs)
```

## Common patterns

### Show onboarding on first launch

```js
if (omega.appState.isFirstLaunch()) {
  omega.windows.show('onboarding');
}
```

### Crash report ping

```js
if (omega.appState.recoveredFromCrash()) {
  omega.sentry.captureMessage('recovered from crash', 'warning');
}
```

### What's new modal after upgrade

```js
if (omega.appState.wasUpgraded()) {
  omega.windows.show('changelog');
}
```

## Test helper

`appState.reset()` wipes the persisted state and resets the in-memory snapshot. Useful in test suites and as a real `Settings → Reset to factory defaults` command.

- Usage reads its opens from here, so after a reset the app's own screen and its analytics (`app_opens`) start the count over together.
