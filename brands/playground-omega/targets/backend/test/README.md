<!-- ========== Default Values ========== -->
# Project tests

`npm test` (= `npx omega test`) boots or adopts a **real Firebase emulator**, seeds it once, then runs every suite under `test/`, each file in its own process. A custom-server backend boots no emulator and runs the suites directly. A plain run is **socket-free past this machine**: a suite's `emulator()` arms a connect trap in its process, and a TCP connect or DNS lookup to any host but loopback throws. The emulator on loopback stays reachable; `--extended` and `--lane=` runs stand the trap down, since they exist to reach real services.

## The flags

Each is optional, and a value follows its flag after `=`. A flag no target takes is refused by name, and nothing runs.

| Flag | What it does |
|---|---|
| `[paths]` | Runs only these suite files, folders or quoted globs, each read from the folder you type it in: `npx omega test test/routes` runs that folder alone |
| `--scope=brand` | This target's own `test/`: the default when you type no path |
| `--scope=framework` | @omega.js/backend's own suites, against this target |
| `--scope=all` | Both: yours, then the framework's |
| `--filter=<text>` | Only the cases whose name holds the text |
| `--pool=1` | The only width backend takes, and the default: every suite shares the one emulator |
| `--extended` | Sets `TEST_EXTENDED_MODE=true` for the run, so suites call REAL external services ([below](#extended-mode-real-external-apis)) |
| `--lane=stripe-live` | The framework's own payment suites alone, against REAL Stripe test-mode events. It needs an `sk_test_` key in `STRIPE_SECRET_KEY` and the Stripe CLI; with either missing it prints one line and runs nothing |
| `--key=<key>`, `--webhook-key=<key>` | The admin key and the webhook key the suites send, in place of `OMEGA_ADMIN_KEY` and `OMEGA_WEBHOOK_KEY` from your `.env`. Each must match the one the backend holds: these flags never change that |
| `--continue` | Goes on past a target check whose fix failed, instead of stopping there. A check that has no fix still stops the run |
| `--target=<names>` | At the brand root only: the targets to run, a comma list of names |

## The unit suites (`test/unit/`)

Three suites ship with the project: the registration and rules-posture skeletons are YOURS to extend, and socket-free is the framework's. They need no emulator, so they also run on a custom-server backend (`projectType: 'custom'`), where a case whose Firebase file is absent skips:

| File | Pins |
|---|---|
| `unit/registration.test.js` | `src/index.js` boots the framework that is actually installed; every route it dispatches to exists and its imports load (a broken require fails here, not at cold start) |
| `unit/rules-posture.test.js` | Every Firestore/Storage path your rules open is declared in the suite: adding a rule is a deliberate act, not a diff nobody read |
| `unit/socket-free.test.js` | The connect trap is armed and refuses: it is what turns a run that lost the trap into a red test. The framework rewrites this file on every verb, so a local edit is lost |

A normal run never calls a real external service: the case gives its answer, or skips. `--extended` calls the real one ([below](#extended-mode-real-external-apis)). What a case may replace is one list, Allowed stand-ins, under [See also](#see-also).

## Layout

Name every test file `<concern>.test.js`: the suffix is how the runner finds it, and a plain `.js` file under `test/` is support code that never runs. What a suite calls decides its kind, never its folder: one that calls `await emulator()` works on the run's seeded emulator, and one that does not is plain Node. A folder is named for the part of your project its suites test, so `npx omega test test/<folder>` runs that part alone:

| Path | Use for |
|---|---|
| `test/unit/` | No-emulator suites: registration, rules posture, socket-free (above) |
| `test/routes/` | Custom HTTP route handlers (`src/routes/<path>/<method>.js`) |
| `test/events/` | Handlers of Firestore triggers and scheduled functions |
| `test/helpers/` | Shared test utilities for your project |
| `test/fixtures/` | Static test data (JSON, sample docs) |
| `test/_init.js` | Once-per-run setup (Firestore seed data, user accounts), below |

Tests run against the Firebase emulator. Use what `await emulator()` answers (the real `omega` instance, a real `ctx`, `firestore`, `http`, `accounts`, `admin`, `rules`, `cron`, `config`, `payments`) instead of mocking, and check with Node's `node:assert/strict`: `npx omega emulator` boots the same environment the tests run against.

## Extended mode (real external APIs)

On a normal run the framework's own routes and libraries stop short of REAL external services (SendGrid, OpenAI, Stripe webhooks, etc.). To exercise those paths for real, pass `--extended`:

```bash
npx omega test --extended            # opt into real external APIs
TEST_EXTENDED_MODE=true npx omega test   # identical, the env-var form
```

`--extended` is the CLI shorthand for the shared, unprefixed `TEST_EXTENDED_MODE` env var standardized across all four OMEGA frameworks. @omega.js/backend propagates it to BOTH the test runner and the running emulator, so a single flag on the test command flips everything, no need to restart the emulator. Anything an extended test creates in an external system MUST be cleaned up by the test (the runner only wipes local Firestore/Auth).

## Coverage

Every feature ships with tests at every surface it exposes: logic (handler suites), wiring (route round-trips over `http.as(...)`), and rules (when Firestore rules change). Skip a surface only when the feature genuinely doesn't have one; "the handler test covers it" does not excuse the route round-trip.

- **Content gets no test, written or run**: posts, team members, pictures, saved translations, every path the brand root's `.gitattributes` marks `linguist-documentation`. What omega makes from them, such as the blog, category and tag pages, gets none here either: omega tests it. Test what omega cannot know, such as a toy of your own theme.

## Quick example

A suite file registers its cases with `describe` and `test` from the framework's public test door (`@omega.js/backend/test`, one of the package's `exports`; a deep `dist/` path is refused), and checks with Node's `node:assert/strict`:

```js
// test/routes/hello.test.js
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess } = require('@omega.js/backend/test');

describe('GET /hello', () => {
  test('answers-ok', async () => {
    const { http } = await emulator();
    const response = await http.as('none').get('omega/hello');
    assertSuccess(response);
    assert.strictEqual(response.status, 200);
  });
});
```

`http.as('<persona>')` signs a request in as `admin`, `user` (the basic account), any seeded account id, or `none`. The door also gives `assertSuccess(response)` and `assertError(response, status?)` for a response, `steps()` for cases that are steps of one flow, and the kit's helpers (`mkTmp`, `ownEnv`, ...); a wait is the case's own `t.waitFor`, a skip `t.skip(reason)`. `ownEnv(vars)` is a copy of `process.env` with `vars` applied, to hand to code that takes an `env`.

`test/_init.js` (shipped beside this file) is an ES module whose default export is a factory, `export default ({ projectRoot, config, omega, ctx }) => ({ accounts, setup })`: it declares extra test accounts and seeds fixtures after the pre-run flush. If it fails to load, is a `module.exports` file or throws, the run stops before any case and names the file.

## See also

The framework's own suites at `node_modules/@omega.js/backend/test/` are worked examples of each kind of suite.

`node_modules/@omega.js/manager/docs/backend/test-framework.md`: full reference for the backend test run (the emulator helpers, extended mode, the lanes, the flags).

`node_modules/@omega.js/manager/docs/shared/testing.md`: what a test may replace (Allowed stand-ins).

<!-- ========== Custom Values ========== -->
## This project's suites

- `unit/mcp-tools.test.js`: every consumer MCP tool loads and names a shipped route.
- `mcp/count-notes.test.js`: the consumer MCP tool `count_notes`, called over `/omega/mcp` as a persona, answers the caller's own count.
