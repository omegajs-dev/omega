# Logging

@omega.js/backend CLI commands automatically save all output to log files while still streaming to the console — in two files per verb, one of which CONTAINS the other.

Every line a verb prints through its command (`this.log`, `logError`, `logWarning`, `logSuccess`) carries the shared tag, `[HH:MM:SS] [@omega.js/backend:<verb>] message`: `BaseCommand` holds one devkit `Logger` named after the verb (`emulator`, `test`, `migrate-rules`), the same build-time logger web, desktop and extension print through (`docs/shared/logging.md`). A bare `this.log('')` stays a blank spacer line. DATA is not a line of text: the JSON `firestore:*`, `auth:*` and `logs:read`/`logs:tail --raw` print goes through `this.print(text)`, bare on stdout, so the JSON itself never carries a tag (the verb's `Target:` line still precedes it). Raw `console.*` calls elsewhere under `cli/` are untagged.

The **verb's whole run** lands in `<projectDir>/logs/<verb>.log`, the lane every OMEGA framework shares (contract: `docs/shared/logging.md` in the Omega repo). It is a SUPERSET: the verb mirrors every chunk its firebase child pipes over to its own stdout, so this file holds the full child stream plus the verb's own lines:

| File | Source | Lifetime |
|---|---|---|
| `logs/dev.log` | `npx omega serve` / `npx omega emulator` — port allocation, the TLS proxy, the stage watcher, **and** the firebase child's whole stream | Truncated each run |
| `logs/build.log` | `npx omega build` | Truncated each run |
| `logs/test.log` | `npx omega test` — setup lines, the port summary, the emulator boot, **and** the runner/emulator child's stream | Truncated each run |

The **firebase children's** output ALSO lands on its own in `<projectDir>/dist/`, not `logs/` — a deliberate exception so it sits inside the staged tree (which the stage step PRESERVES across re-stages) and can be grepped alongside the runtime it drove.

## Log files

The child-only files, all in `<projectDir>/dist/` — the same lines the verb log carries, with none of the verb's own around them (and the only ones that roll mid-run):

| File | Source | Lifetime |
|---|---|---|
| `dev.log` | `npx omega serve` — @omega.js/backend's local dev server (Firebase serve) | Overwritten each run |
| `deploy.log` | `npx omega deploy` — Firebase deployment output (function uploads, hosting deploys, errors) | Overwritten each run |
| `emulator.log` | `npx omega emulator` — full emulator output (Firebase emulator + Cloud Functions logs); also `npx omega test` when it starts its own emulator | Overwritten each run |
| `production.log` | `npx omega logs:read` / `npx omega logs:tail`: production Cloud Function logs from Google Cloud Logging, one entry of raw JSON per line | Overwritten each run |

The `dev`/`test` names match desktop, extension and web for cross-framework parity.

## The debug logs of firebase-tools

| File | What it holds | Lifetime |
|---|---|---|
| `logs/firebase-debug.log` | What the firebase CLI logs of itself, for every firebase a backend verb starts | firebase-tools takes it away when all went well |
| `firestore-debug.log`, `database-debug.log`, `pubsub-debug.log`, `ui-debug.log`, at the target's root | What each emulator logs of itself | Written over when that emulator starts |

- A verb names the first place in `FIREBASE_DEBUG_PATH`, firebase-tools' own setting. One you set in the shell wins. The emulators have no such setting.
- No verb sweeps any of them, so they are there after a crash.
- **The suites of an `omega test` do not get the variable**: a firebase that a suite starts logs in its own target. A suite of omega's that starts a verb takes its environment from `childEnv()` (`test/lib/_backend-target.js`), which leaves it out too.

## attach-log-file utility

`src/cli/utils/attach-log-file.js`: shared DRY utility (same pattern as extension, web and desktop). Intercepts `process.stdout.write` / `process.stderr.write` to tee all output to a log file while preserving console display. ANSI codes stripped from file output for grep-friendliness.

```js
const attachLogFile = require('../utils/attach-log-file');

const detachLog = attachLogFile(this.getLogsPath('deploy.log'));
try {
  // ... run command: all stdout/stderr is now teed to the log file ...
} finally {
  detachLog();
}
```

- **Singleton, stackable**: the default export is a process-wide singleton, and attaches of different paths on it stack (a verb run inside another verb's process). A verb detaches through the handle its own attach returned, never a blind `attachLogFile.detach()`, so it takes off only its own layer; a test harness that runs a verb takes `attachLogFile.mark()` first and calls the restore it returns after
- **Factory**: `attachLogFile.createTee()` returns an independent tee for stacking, with LIFO detach
- **Idempotent**: attaching the same path twice returns the existing handle
- **Crash-safe**: writes go to an open fd synchronously, so the lines describing a crash survive it
- **Synchronous detach**: `detach()` restores the writers and closes the fd — it returns nothing and there is no buffered tail to flush
- **Truncate on attach**: a new launch clears the previous run's file
- **CI no-op**: under `CI` / `GITHUB_ACTIONS` the tee declines — the runner captures its own output

Every verb attaches it through `BaseCommand#attachVerbLog(verb)` for the `logs/` lane; `deploy.js` attaches a `dist/` path directly. The `serve`/`emulator`/`test` commands additionally pipe their firebase CHILD into `createChildLog()` — the same sink plus the mid-run `roll()` that reset-sentinel polling and reload detection need.

## What gets captured

`npx omega test` writes one test log, `logs/test.log`: the verb's own lines plus the kit's runner's whole output, which flows through the verb's streams. The runner writes no `dist/` file of its own. When the run starts its own emulator, the emulator's traffic also lands in `dist/emulator.log` (it delegates to the emulator command).

All files are gitignored (`logs/` as a directory, `dist/` output via `*.log`). Reset sentinels (`*.log.reset`), the watch trigger file, and `test-mode-<hub port>.json` live separately in `<projectDir>/.temp/`: transient internal signals with no debugging value.

## See also

- [cli-logs.md](cli-logs.md) — `npx omega logs:read` / `logs:tail` flag reference (the commands that feed `production.log`)
- [test-framework.md](test-framework.md): the test runner whose output `logs/test.log` holds
