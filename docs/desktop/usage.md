# Usage

Tracks app-launch + hours-of-use stats. Sister of legacy @omega.js/desktop's Usage library, but uses `omega.storage` instead of a separate electron-store.

## What's tracked

```js
omega.usage.opens()              // total app launches: omega.appState.getLaunchCount()
omega.usage.hoursTotal()         // cumulative hours-of-use across clean exits
omega.usage.hoursThisSession()   // live, computed from session start
omega.usage.installedAt()        // ISO text of omega.appState.getInstalledAt()
omega.usage.toJSON()             // all of the above as a structured-cloneable object
```

## How it accumulates

[App state](app-state.md) is the one home of the launch count, the install date and the last launch and quit times. Usage stores only the one number app state has no home for, the total hours of use (`storage.usage`):

```js
{
  hoursTotal: 4.75,
}
```

On boot, after `omega.appState` has started:

1. Read the stored `hoursTotal`.
2. If app state's previous launch has a quit time (`getLastQuitAt()`), add `(getLastQuitAt() - getLastLaunchAt())` to `hoursTotal`. This is the "previous session ended cleanly" case.
3. If it has none, the previous session crashed, and no hours are credited: how long it ran is unknown.
4. Write `{ hoursTotal }` back. App state writes the quit time on a graceful quit; usage has no quit listener of its own.

So `hoursTotal` is intentionally a lower bound: it never over-counts crashed sessions.

An install that predates this shape had `opens`, `installedAt`, `lastLaunchAt` and `lastQuitAt` under `storage.usage` too. Its first launch on this version writes `usage` as `{ hoursTotal }`, so they leave the store, and app state's count stands. The two counts differed only where the app called `appState.reset()`, and the count since that reset is the right one.

`hoursThisSession()` is computed live from `(Date.now() - sessionStart) / 3600000`, so it is never stale.

## Renderer

```js
const snap = await window.desktop.usage.get();
// { opens: 12, hoursTotal: 4.75, hoursThisSession: 0.05, installedAt: '...' }
```

## Tests

- `test/main/runtime/usage.test.js`: opens answers app state's count, an old `usage` record is cut to `{ hoursTotal }`, hoursTotal accumulation from a clean prior session, no credit for a crashed one, installedAt as app state's date, IPC handler.
