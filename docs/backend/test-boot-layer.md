# Test Framework — Boot Layer

- The `test/boot/` suites are @omega.js/backend's framework smoke, part of its own `npm test` ([test-framework.md](test-framework.md#self-test-the-packages-own-suites)).
- That self-test runs against the sandbox brand's backend target by default; `OMEGA_TEST_BOOT_PROJECT` points it at the **bundled fixture Firebase project** instead, and the verb brings up the emulator against it.
- @omega.js/backend's equivalent of the extension's `OMEGA_TEST_BOOT_PROJECT` boot layer and web's site-boot layer.

## What boot tests verify

Things that ONLY break when the whole self-test path assembles correctly:
- The Firebase emulator boots against the fixture (functions, firestore, auth, hosting, …)
- The fixture's `src/index.js` runs `initialize()` inside the emulator's functions runtime: the **local** `@omega.js/backend` (reached through the require climb, or linked in where the climb cannot reach it) loads and wires the built-in `omega_api` function
- The hosting rewrite routes `/omega/**` → `omega_api`
- A health request returns `200` with the fixture's `projectId` (`demo-omega-backend`) and the live `backendVersion`

If the boot smoke passes, the framework at minimum *boots a consumer backend end-to-end*, catching a class of integration breaks (a broken `initialize()`, mis-wired `omega_api`, bad hosting rewrites) that no single handler test covers.

## Test file shape

- The same shape as every other @omega.js/backend suite ([test-framework.md](test-framework.md#the-shape-of-a-suite)): `describe` and `test` from the door, helpers from `emulator()`.
- The package's `test/boot/` holds only what proves the boot itself: `emulator-boots`, `seeded-accounts` (every persona the run seeds) and `fixture-config` (the bundled fixture's config loads clean).

```js
const { describe, test, emulator, assertSuccess } = require('@omega.js/backend/test');

describe('Boot smoke: fixture emulator + omega_api reachable', () => {
  test('omega_api-health-responds-over-hosting-rewrite', async () => {
    const { http } = await emulator();
    const response = await http.get('omega/health');
    assertSuccess(response, 'omega_api /health should respond through the emulator');
  });
});
```

## The bundled fixture project

`src/test/fixtures/firebase-project/` — a minimal, committed @omega.js/backend consumer backend:

- `firebase.json` + `.firebaserc` — a **`demo-` project** (`demo-omega-backend`) so the emulator NEVER touches real Firebase; emulator ports from `DEFAULT_EMULATOR_PORTS`; hosting rewrite to `omega_api`.
- `src/index.js`: the one-line `initialize()` bootstrap (mirrors a real consumer).
- `package.json` + `config/omega.json5`: fake brand/config (no real secrets).
- `storage.rules` / `database.rules.json` / `firestore.indexes.json` — minimal locked rules (`omega_api` uses the Admin SDK, which bypasses rules). `firestore.rules` is NOT committed — the boot seeds it from the setup SSOT (`templates/firestore.rules`, the BRAND source half, exactly as shipped) and the stage compiles the framework half in, so the `rules/` suite exercises the same `dist/firestore.rules` artifact a consumer deploys ([#255](https://github.com/omegajs-dev/omega/issues/255)). The seed never clobbers: an edit to the fixture's copy survives the run that reads it.

- **Runtime-only, gitignored** (never committed): before boot, the test command:
  - symlinks the local `@omega.js/backend` (+ `firebase-admin`/`firebase-functions` from @omega.js/backend's own `node_modules`) into the fixture's `node_modules`, where its require climb cannot reach them;
  - injects the fixture admin keys + `OMEGA_NAMESPACE` into the env;
  - generates a **throwaway RSA `service-account.json`** (emulator-only: a `demo-` project never authenticates against Google);
  - seeds the brand-half `firestore.rules` that the stage compiles into `dist/firestore.rules`.
- All of this lives in `setupSelfTest()` / `linkFixtureDeps()` / `ensureFixtureServiceAccount()` / `ensureFixtureRules()` in [src/cli/commands/test-self.js](../../packages/backend/src/cli/commands/test-self.js).

Two packaging details keep the fixture sound: the fixture's `.firebaserc` is **re-included over the repo's global `.firebaserc` ignore** (the emulator boots with no `--project` flag, so it resolves `demo-omega-backend` from that file, so a fresh clone needs it), and the self-test links `@omega.js/backend` and the firebase packages into the fixture only where its require climb cannot reach them, through devkit's `linkFixtureDeps()` (`./test/fixture-links`), and **removes the links when the run ends**, however it ends (a link back at the package is a directory cycle a recursive walk loops on).

## `OMEGA_TEST_BOOT_PROJECT`

| Env | Purpose |
|---|---|
| `OMEGA_TEST_BOOT_PROJECT` | Root of a Firebase project the package's own `npm test` runs against instead of the sandbox brand's backend target. Set it to the bundled fixture (`dist/test/fixtures/firebase-project`), or to a **real consumer** (e.g. `brands/playground-omega/targets/backend`) without `cd`-ing into it. |

## What happens in a consumer run

- A consumer's bare `omega test` starts the kit's runner in its own target, so the framework's `test/boot/` is never among its suites. `--scope=framework` runs it against the target, with the rest of the shipped `test/`.
- Consumers run their own `routes`/`events`/`rules` suites against their own emulator as normal.

## Why this exists

- @omega.js/backend has no pure-logic test layer: every `routes`/`events`/`rules` suite needs a live emulator + a real project.
- The boot suites are the fast smoke proving the framework still boots a consumer backend, the @omega.js/backend analog of "does the extension load?" (extension) / "does the site boot?" (web): `npm test -- test/boot` runs them alone.
- The FULL framework suite also passes against the fixture (`OMEGA_TEST_BOOT_PROJECT` naming it): the fixture carries corpus-parity payment config and boot-syncs the canonical rules exactly for that.

## See also

- [test-framework.md](test-framework.md) — overall harness, running/filtering, context object, assertions, auth levels
- [logging.md](logging.md): the log files a run writes, in `logs/` and `dist/`
- [environment-detection.md](environment-detection.md): `omega.isTesting()` and the environment signals
