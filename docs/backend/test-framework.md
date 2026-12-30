# Test Framework

## 🚫 NEVER mock — test against the real emulator (HARD RULE)

Tests run against a **real Firebase emulator** (real Firestore/Auth). **Do NOT hand-roll fake/stub/mock objects**: no mock instance, mock admin, hand-built `omega`, fake Firestore or admin, stubbed `ctx`, or fake HTTP. `await emulator()` answers the **real** booted `omega`, `ctx`, `firestore`, `http`, and `accounts` (see [the emulator helpers](#the-emulator-helpers)). Use them.

- Call routes over `http.as(...)`; call handlers/helpers with the real `omega`/`ctx` from `emulator()`; read/write/verify with the real `firestore` helper.
- **A pure function is called directly**: one with zero I/O can be `require()`d and called with plain inputs (nothing to mock). The instant it touches Firestore, it must run for real against the emulator.
- **A normal run never calls a real external service** (OpenAI, PayPal, GitHub, SendGrid, Beehiiv, Stripe): the case gives its answer, or skips. `--extended` calls the real one ([Allowed stand-ins](../shared/testing.md#allowed-stand-ins), [Extended Mode](#extended-mode-test_extended_mode)).
- **Anything an extended test creates in an external system must be cleaned up by the test** (cancel the PayPal invoice, etc.): the runner's pre-test wipe only covers local Firestore/Auth.
- **A live GitHub case writes to one repo of its own, never to a website's or to the public newsletter assets repo**: `<account>/omega-live-test-omega`, private, `<account>` the owner of the run's `GH_TOKEN` (`test/lib/_live-repo.js`).
  - No website, workflow or deploy is built from it, so what a run cut off halfway leaves there can go nowhere.
  - Each case clears it first: its two branches go to one new commit that holds a README and the case's own files, and every other branch is deleted. So nothing is deleted at the end.
  - The upload of a newsletter's files, whose repo is fixed in shipped code, runs there too: `inPlaceOf()` puts the live repo in place of the public one at the test's own `fetch`, and stops a request for any other repo before it leaves.
  - The first live run makes the repo. So does an `--extended` run of omega's own tests in any brand, on that token's account.
  - A repo of that name that was not made for this is refused, never cleared: it is told by its description.
- **A live campaign goes to a made-up address, so to nobody, and leaves nothing at SendGrid**, however an earlier run ended ([A live campaign](#a-live-campaign)).

If you're writing `const mockX = {...}` to satisfy a function under test, STOP and pass the real `omega` or `ctx` from `emulator()` instead.

- **What a test may replace is one list, shared by every framework**: [Allowed stand-ins](../shared/testing.md#allowed-stand-ins). On the backend that is mostly a provider's API, a failed write or lookup, and the instant two writers meet. If you can run it for real, you must.

### A Firestore of the case's own

- A framework suite whose case must hold a whole collection, or write a document the run's triggers would answer, opens a Firebase project of its own on the run's emulator: `ownFirestore({ docs, authUids, authUsers })` ([test/lib/_own-firestore.js](../../packages/backend/test/lib/_own-firestore.js)). `authUids` are accounts that need a uid alone, and `authUsers` whole Auth records.
  - It answers `{ admin, read, all, changed }`, with `admin` what the code under test takes. No other suite sees the project, no function of the run fires on it, and it is cleared when the case ends.
- The faults no emulator gives on demand lie over that real client, one at a time ([test/lib/_firestore-faults.js](../../packages/backend/test/lib/_firestore-faults.js)):
  - `failWrites` fails one document's write, with the whole batch or transaction holding it, and `failLookups` throws from one query;
  - `aroundReads` lands another writer before or after a document is read, and `meetAtReads` holds racing callers together.
  - Every other call still reaches the emulator.
- A route that fans out to other brands' backends is called directly, over its own project, with only `fetch` replaced, since each child is a live backend (`test/routes/marketing/webhook-forward-fan-out.test.js`). Its gate runs over real HTTP in `webhook-forward.test.js` beside it.

### An instance and a ctx of the case's own

- A framework suite that needs a config, an env or a Firestore the run's instance does not have boots a real one, never a hand-built `omega` or `ctx` ([test/lib/_own-omega.js](../../packages/backend/test/lib/_own-omega.js)). It needs no emulator.
  - `ownOmega({ config, admin, cwd, env, instance })` is the bundled fixture booted fresh. Each `config` key replaces the fixture's whole, and `admin` is the one `ownFirestore` answers.
  - `ownContext(omega, exchange, { user })` is a real `Context` on any instance, the run's too. It answers `{ ctx, calls, logs }`: `calls` is every line with its level, the debug ones included, and `logs` the text of those a normal run prints. `user` signs a caller in.
  - `ownMailer({ config, admin, exchange, user })` is both, for a handler that mails, a route's `exchange` and `user` among its options. Each email runs the real mailer up to the capture; `sent` is what each send was given, `statuses()` how each ended, and `mails()` each mail as it was built for SendGrid.
- A part that reaches a cloud is replaced on them alone: `ctx.ai.request`, `ctx.email.sendCampaign`, or `globalThis.fetch`, which every provider's request reaches.

### The steps of a sign-up, in any order

- `signupLane(t, { people, docs, files })` ([test/lib/_signup-lane.js](../../packages/backend/test/lib/_signup-lane.js)) runs each step of a sign-up by itself, over a project of the case's own: `created(uid)`, `browser(uid)`, `work(uid)`, `cron()` and `deleted(uid)`.
  - Every step is the real function, handed what Google sends it. So a case puts them in any order, runs two at the same moment, or leaves one out, as a lost call would.
  - An account of it is a minute old unless the case names another time (`person(name, { created })`): to the backend, one of a day or more is no new sign-up.

### Whole requests, and every line they write

- `ownBackend(t, { docs, config, env })` ([test/lib/_request-lines.js](../../packages/backend/test/lib/_request-lines.js)) boots an instance in full and serves it, over a Firestore of the case's own. Its `ask({ path, method, body, key })` answers `{ status, text, lines, debug }`: `lines` is what a normal run prints, `debug` what `OMEGA_DEBUG` adds.
- `mailingServices(t)` beside it stands in for SendGrid and Beehiiv, which are clouds.

### The links of a mail

- [test/lib/_mail-links.js](../../packages/backend/test/lib/_mail-links.js) reads a drawn mail's links as a mail app does: `hrefOf(html, words)` is the address of the one link that says these words, `valuesOf(address)` the values it carries, and `linkOf(html, words)` both, the `utm_` values apart from the rest. `webLinksOf(html)` answers each link to a website that way.
- `textOf(html)` beside them answers the words of a mail as its reader sees them, one space between any two.

### A deploy

- A suite that runs a real `omega deploy --direct` goes through `runDeploy(t, dir, argv, { list, tools, upload })` ([test/lib/_deploy-lane.js](../../packages/backend/test/lib/_deploy-lane.js)), on a target of `targetDir()`.
  - It puts a stand-in `firebase` first on the PATH, which answers `--version` and `functions:list`, and a registry on this machine for the npm that locks the upload. `targetDir({ project: true })` holds the key a deploy of functions needs.
  - A suite that starts the verb itself takes `npmSettings` and `firebaseUploading` from the same file.

### A brand's repo on GitHub

- `githubRepo({ main: files, 'omega-deploy': files })` ([test/lib/_github-repo.js](../../packages/backend/test/lib/_github-repo.js)) is a GitHub repo in memory, for a route that writes files or takes them away. A commit moves its branch, so a second call reads what the first one left.
  - The first branch you name that is not `omega-deploy` is the default one, whatever its name. The host of a post's pictures is answered too, and `repo.pictures` lists each address that was asked for.
  - It refuses what GitHub refuses: a commit that deletes a file that is not there, and a move of a branch somebody else moved. `repo.on(matches, act)` makes one call fail.
- `runAgainst(file, targets, data, { github })` ([test/lib/_cms-target-harness.js](../../packages/backend/test/lib/_cms-target-harness.js)) runs one route of a post or a file over it, and `deleteAgainst(targets, data, { github })` the delete of a post.
  - The helpers there run a deployed backend unless a case names another environment, since [no other asks GitHub](admin-post-route.md#on-your-own-computer).

### A payment provider's answers

- A payments suite swaps a provider's transport through [test/lib/_webhook-harness.js](../../packages/backend/test/lib/_webhook-harness.js), never by hand.
  - `withPayPalRequest(request, fn)`, `withChargebeeRequest(request, fn)` (which also points `init` at the test site) and `withCoinbaseRequest(request, fn)` share one swap, and put the client back when `fn` ends.
- `requestReturning(responses, calls, { provider })` is the stand-in they take, `paypal` unless named:
  - it answers by exact endpoint, a body copied or a function called, and a miss throws that client's own 404;
  - it records each call in `calls` as `{ endpoint, options }`.
- `stripeError(kind, message)` is the one Stripe error a stand-in throws: `missing`, `invalid` or `unreachable`.
- `paypalPlanList(productId)` is the one spelling of PayPal's plan-list endpoint. An endpoint carrying the clock's now is answered exactly, with the clock held (`t.mock.timers.enable({ apis: ['Date'], now })`).
- A suite builds a stored date with `stamp(moment)`, the `{ timestamp, timestampUNIX }` pair of one whole second, now when none is given. It imports `@omega.js/client/modules/stamp.js`, as the source and the seed do, or takes it from the harness.

## Test coverage — every surface gets a test (HARD RULE)

A feature is not done when it works — it's done when every surface it exposes is covered:

| Coverage | Where | Proves |
|---|---|---|
| **Logic** | `test/routes/` / `test/events/` | The handler does the right thing, exercised against the real emulator (real `omega`, `ctx`, Firestore) |
| **Wiring** | Route round-trips over `http.as(...)` | The route is registered, auth-gated, schema-validated, and answers correctly over the real HTTP surface — this IS @omega.js/backend's end-to-end |
| **Rules** | `test/rules/` suites | Firestore AND Realtime Database security rules permit/deny exactly as intended (required whenever rules change) |

@omega.js/backend has no UI layer: a feature's UI coverage lives in the consuming frontend (web, extension, desktop), which has its own mirrored coverage convention. A normal run never calls a real external service: the case gives its answer, or skips. `--extended` calls the real one ([Allowed stand-ins](../shared/testing.md#allowed-stand-ins)).

**Skipping a surface is the exception, not the default.** Skip ONLY when the feature genuinely doesn't expose that surface (a pure helper has no route; a route that touches no Firestore docs needs no rules test). Convenience is never a reason: "the handler test already covers it" does NOT excuse the route round-trip — handler tests prove the logic, round-trips prove the wiring (a route can be unregistered or mis-gated while every handler test stays green). When in doubt, write the test.

- **Content gets no test, and neither does what omega makes from it**: [what needs no test in a brand](../shared/testing.md#what-needs-no-test-in-a-brand).

## Running Tests

- **Where to run:** `npx omega test` runs in a **backend target**: `npx omega test --target=<name>` at a brand root, which runs the target's own `npm test`, or in any folder of the target or of a standalone project.
- A single `npx omega test` **auto-launches the emulator** (Option 2 below): you don't need to start one first.
- The verb stages the target, boots or adopts the emulator and seeds it once, then starts the kit's test runner (`workkit test`, from the installed `workkit-core`) in the target: every suite file in its own process, one at a time, ending on one totals line.
- A suite registers its cases with `describe` and `test` from `@omega.js/backend/test` and checks with Node's own `node:assert/strict`: the kit's shape ([testing.md](../shared/testing.md)).

```bash
# Option 1: Two terminals
npx omega emulator  # Terminal 1 - keeps emulator running
npx omega test      # Terminal 2 - runs tests

# Option 2: Single command (auto-starts emulator) — the usual way
npx omega test
```

### Self-test: the package's own suites

- `npm test` in `packages/backend` (the parse audit, then `node dist/cli/run.js test`) is the framework self-test.
- The package has no `firebase.json`, so the verb points the run at the sandbox brand's backend target ([`brands/sandbox-brand/targets/backend`](../../brands/sandbox-brand/targets/backend)) and boots or adopts that target's emulator.
- It starts the kit's runner in the package root over every folder of its `test/` but the [lane](#opt-in-lanes---lane) folders, `boot/` included.
- `npm test -- test/rules` runs that folder alone; at the monorepo root, `npx omega test packages/backend/test/rules` runs the same ([testing.md](../shared/testing.md#a-frameworks-own-suite-the-monorepo-root)).
- `OMEGA_TEST_BOOT_PROJECT=<path>` names another backend project to run against: the **bundled fixture project** (`dist/test/fixtures/firebase-project`, from [`src/test/fixtures/firebase-project/`](../../packages/backend/src/test/fixtures/firebase-project)), or a real consumer such as [`brands/playground-omega/targets/backend`](../../brands/playground-omega/targets/backend).
  - **Boot layer reference: [test-boot-layer.md](test-boot-layer.md).**
- When the project is not on disk (an installed package has no sandbox brand beside it), the run stops before anything boots, naming `OMEGA_TEST_BOOT_PROJECT`.
- A consumer run takes no framework suite unless it asks: a bare run is the target's own `test/`, `--scope=framework` runs this package's shipped `test/` against the target (the lane folders left out), `--scope=all` both, and an opened [lane](#opt-in-lanes---lane) is the framework scope.

#### The machine home

- The package's own run, against the bundled fixture or the sandbox brand's target, runs on a scratch home: the verb's `fixtureScratchHome` (`@omega.js/devkit/test/scratch-home`) takes an empty one before its first config load, so it, the runner, every suite and the emulator's workers record into a temp `OMEGA_HOME` and the machine's brand list stays as it was.
- A consumer run, and a self-test against any other project `OMEGA_TEST_BOOT_PROJECT` names, keep the real home in the verb: it records its brand and reads the real list, which a sub-brand needs to find its parent. A brand tested in the computer's temp folder leaves no line there ([company.md](../manager/company.md#a-copy-in-the-temp-folder)).
- Every suite file runs on a throwaway home of its own, taken by the test door ([testing.md](../shared/testing.md)). Under the verb it starts with a copy of the verb's brand list, so a suite still finds a parent, and a temp brand a framework suite loads lands only in that copy.
  - A case that needs a brand list of its own hands the code an `env` naming one, `ownEnv({ OMEGA_HOME: mkTmp('my-home-') })` ([testing.md](../shared/testing.md#a-tests-environment)).
- The function scan firebase-tools runs at an emulator boot or a deploy builds its own environment, with no `OMEGA_HOME`, so `Omega.initialize` records nothing in it (`FUNCTIONS_CONTROL_API` is `true` there); the verb that started it has already recorded the brand.

### The runner

`omega test [--scope=brand|framework|all] [--filter=<text>] [--pool=<n>] [paths]` in a backend target ([src/cli/commands/test.js](../../packages/backend/src/cli/commands/test.js), with the stack in `test-stack.js`, the seed in `test-seed.js` and the package's own project in `test-self.js` beside it), in order:

1. **It refuses a word or flag no run takes** by name and runs nothing (`readTestArgs` in `@omega.js/devkit/test/scope`, [testing.md](../shared/testing.md#the-flags)): a prefix word (`framework:`, `project:`, `brand:`, `full:`, `mgr:`, `omega:`, `backend:`) naming `--scope`, a mistyped or gone flag, an unknown `--scope`, a `--filter` with no text after `=`, and a `--pool` other than 1, since every suite shares the one emulator. A `--lane` with a `--scope` other than `framework` is refused too: a lane's suites are the framework's.
2. **It names `testing`** for the run and tees it to `logs/test.log` ([Log Files](#log-files)); `--extended` sets `TEST_EXTENDED_MODE` and prints the warning lines.
3. **The target checks**: `ensureTarget` scaffolds what a fresh target lacks, then the checks run, healing what they can and halting on what they cannot. The bundled fixture skips both.
   - `--continue` goes on past a check whose fix failed, its failure still in the summary, instead of halting there. A check that has no fix, such as a `database.rules.json` with no omega block or with one of its names twice, halts the run all the same ([cli-output.md](cli-output.md)).
4. **The paths are checked before anything boots**, against each scope's suites by the kit's own suite walk (`runScopes` in `@omega.js/devkit/test/run-kit`, the one entry every framework's verb runs through): a path naming no suite prints `No test file matches "<path>".` and the run exits 1, so a typo costs a second rather than a whole stack.
5. **It stages `dist/`**, writes the [test-mode file](#extended-mode-test_extended_mode), reads the port map (a running emulator's published map wins) and loads the config.
   - A missing `config/omega.json5`, `cloud.config.projectId`, admin key, webhook key, `brand.id` or `brand.url` is one error line, and the run exits 1.
   - `--key=<key>` and `--webhook-key=<key>` set the admin key and the webhook key the suites send, `OMEGA_ADMIN_KEY` and `OMEGA_WEBHOOK_KEY` from the `.env` cascade when left off.
   - They never change the keys the backend checks, which stay those in its own environment, so each must match the one the backend holds.
6. **Boot or adopt**: it adopts a running emulator only when it proves to be this project's ([Project mismatch detection](#project-mismatch-detection)), else boots its own (Java and the Firebase CLI on the machine), and tears that one down when the run ends. A custom-server backend boots nothing.
7. **The pre-flight, once per run, in the verb's own process** ([src/cli/utils/test-run.js](../../packages/backend/src/cli/utils/test-run.js)), in order:
   - the install check: `@omega.js/backend` running from `~/node_modules`, an accidental home install that shadows every project's own copy, fails naming the `rm -rf` that fixes it;
   - the hosting health check, and the project-mismatch check (the health endpoint's `projectId` against this project's);
   - the [persona seed](#test-data-cleanup--at-the-start-of-every-run) and the accounts' rules roles;
   - the [connect trap](#the-connect-trap), then each `test/_init.js` `setup()` once ([below](#test_initjs--pre-test-lifecycle-hook)).
   - A custom-server backend skips the health check and the seeds.
8. **The run facts**: the config (with the run's `apiUrl`, `emulatorPorts`, `projectDir`, `custom`, keys and `domain`), the seeded accounts and the hooks' accounts table, in one JSON file named by `OMEGA_TEST_RUN` (devkit's [src/test/run-facts.js](../../packages/devkit/src/test/run-facts.js)). [`emulator()`](#the-emulator-helpers) reads it in each suite.
9. **The kit's runner** over each chosen scope, brand first, `workkit test --pool=1 [paths] [--filter=<text>]`, through `runScopes` ([devkit/index.md](../devkit/index.md#test-modules-srctest)).
   - Its env is this process's with the run's over it: the resolved ports, the emulator hosts, `GCLOUD_PROJECT`, an opened lane's vars and `OMEGA_TEST_RUN`.
   - The `brand` scope starts in the target root; the `framework` scope, a self-test and a lane run start in the package root, the target's root in `OMEGA_TEST_TARGET_ROOT`.
   - In a consumer that package root is the install under the target's git-ignored `node_modules`, and `runScopes` reads it as in no work tree, so the kit still finds its suites ([devkit/index.md](../devkit/index.md#test-modules-srctest)).
10. **The documents the suites left are held to omega's field names**, before the emulator goes ([the check](#the-check-of-the-documents)).

The verb's exit:

- It exits with the runner's code: 0 on a green run, non-zero on a failed case or a run error.
- **A green run whose documents break the field names exits 1.** A red run keeps its own code and names the documents too.
- A pre-flight failure ends the run before any suite with its reason printed once, on one `Pre-flight <step>: …` error line (`Pre-flight health check: …`), and exit 1.
- A broken `test/_init.js` is one line naming the file and the cause, and exit 1 the same way.
- **The runner ends with the verb.** A stop signal (SIGINT, SIGTERM, SIGHUP) sends the runner one SIGINT, then tears down an emulator the run booted, and the run answers 128 plus the signal's number.
  - `runScopes` hears it, from before the boot on, so a stop while the emulator boots or the seed runs ends every process too. The boot hands its teardown over before it starts, so a stop during it waits for the same cleanup `omega emulator` does, the port check included, and no second boot starts.
  - A second one, more than 250 ms after the first one's handler has ended, ends the run at once, killing what is left of that emulator's process tree.
- A verb that dies with no signal reaching the runner (a SIGKILL, a crash) still ends it and the emulator, within about four seconds ([devkit/index.md](../devkit/index.md#a-forced-end)).

### How the files run

The kit's runner's own rules ([testing.md](../shared/testing.md), the kit's `docs/tests.md`), with one file at a time:

- **Each file runs in its own process**, with the runner's folder as its cwd, so one file's module state, env, `require.cache` mocks and connect trap never reach another.
- **One file at a time** (`--pool=1`): every file shares the one emulator and its seeded accounts.
- **Each file's output prints whole, in sorted order**, and the run ends on the kit's totals line.
- **A case's limit is the kit's `CASE_TIMEOUT`** (120000 ms) unless its own `timeout` option says otherwise; a file's process lives at most the kit's `SUITE_TIMEOUT` (600000 ms) unless the file states its own with `suiteTimeout(<ms>)` ([shared/testing.md](../shared/testing.md#mirrored-suite-shape)).
- **A file that registers no case fails the run**, naming it, as the kit does.
- **Each file ends what it opened**: `emulator()` hangs an `after` hook on the file, which ends the file's rules context and deletes its firebase-admin apps, pass or fail.

### The check of the documents

- After the last suite the verb reads every collection of the emulator's Firestore, and holds each document to [the fields every document shares](firestore.md#the-fields-every-document-shares). A run of a few files is held to them as a whole one is.
- Each fault is one error line. It names the first five documents and how many more there are:

| The line | What to do |
|---|---|
| `essays: 2 documents have no owner (essays/a, essays/b). ...` | Store the person's id as `owner`, or `null` for nobody. A collection that belongs to nobody [goes into the config](firestore.md#a-collection-that-belongs-to-nobody) |
| `essays/a: createdAt is called metadata.created.` | Store the field under the name the line gives |
| `gifts/a: senderId holds a person's id, and omega's list has no field of that name. ...` | The document's own person is `owner`. A second one has the field the line names |
| `gifts/a: members is no list of ids, ...` | Store the ids alone, as a list. The same goes for `seller`, a single id |
| `orders/a: note.by holds the owner's id, and the deletion of their account leaves it there: the collection is kept. ...` | Name the field in the collection's `remove` ([an exception](personal-data.md#an-exception)) |
| `orders/a/notes/b: by holds the owner's id, and the deletion of their account leaves it there: orders/a is kept, with all that lies below it.` | Leave the id out there. What lies below a kept document stays with it |

- It knows a person's id by the accounts of the Auth emulator. `auth.uid` in an account's record is the id of its own `owner`, so it is no fault.
- **So a suite that stores a document gives it an `owner` as a route does**, `owner: null` for nobody.
- **What it does not see**: a document a suite deletes again before the end, a write no suite makes, and the Realtime Database.
- A stopped run and a custom-server backend have no such check. A check that cannot read the emulator is an error line and a 1.

### Filtering tests

```bash
npx omega test                                   # every suite under the target's test/
npx omega test test/routes/marketing             # every suite under that folder
npx omega test test/rules/user.test.js           # only that file
npx omega test test/routes/user test/routes/admin   # several paths
npx omega test "test/**/*.rules.test.js"         # every suite file the quoted glob matches
npx omega test --filter=owner-can-read           # only the cases whose name holds the text
npx omega test ../../node_modules/@omega.js/backend/test/rules   # @omega.js/backend's own rules suites, against this target

# OMEGA_DEBUG=1 emits debug-level lines (full records, raw payloads) when diagnosing
# Combine with extended mode for tests that hit real APIs (--extended sets the shared TEST_EXTENDED_MODE)
npx omega test --extended test/routes/marketing/push-send.test.js
```

- A path is a suite file, a folder or a quoted glob, read from the folder the command runs in ([testing.md](../shared/testing.md#the-flags)). One picking no suite stops the run before anything boots: `No test file matches "<path>".`, exit 1 ([#814](https://github.com/omegajs-dev/omega/issues/814)).
- A bare run is every suite the kit finds under the target's `test/`; `--scope=framework` runs the package's shipped suites against the target, `--scope=all` both ([testing.md](../shared/testing.md#how-a-scope-runs)).
- `--filter=<text>` runs only the cases whose name holds the text, and one that matches no case fails with the kit's `No case matches <text>`, exit 1.
- Inside a brand-root fan-out the manager sets `OMEGA_TEST_FANOUT=1` on every forwarded run, and a filter that matches no case answers the no-match exit 3 instead of failing here ([docs/shared/testing.md](../shared/testing.md#brand-root-cp94b)). The brand root checks the paths itself and hands this target only those that reach it.

## Project mismatch detection

The verb adopts an already-running emulator only when that emulator **proves** it belongs to this project. "Something is listening on the functions port" is not proof: reading it as one adopted another brand's stack on the classic ports and died on a health fetch against the wrong project ([#258](https://github.com/omegajs-dev/omega/issues/258)).

Identity comes from firebase-tools' own **locator file**, not from the hub's HTTP API. A running hub writes `hub-<projectId>.json` (`{version, origins, pid}`) for the life of the stack, in the temp folder of its own a stack omega booted has (`oemu-<random>`), else in the machine's, and both are read. The file NAME is the project id. A locator counts only when it claims this hub port (matched against its `origins`) **and** its `pid` is still alive — firebase-tools does not always remove the file, so a crashed run's leftover would otherwise name a hub that is long gone. Two live claims on one port mean one file is stale with a recycled pid, and nothing says which: ambiguous reads as unproven.

The decision (`decideEmulatorAdoption` in [src/cli/utils/emulator-adoption.js](../../packages/backend/src/cli/utils/emulator-adoption.js)):

| Evidence | Outcome |
|---|---|
| Another test run of this project is up, and no `npm start` | `test-run`: never adopted, since each run empties its database at its start |
| This project's own live `.temp/ports.json`, the one of `npm start`, publishes that functions port | adopt (`ports-file`) |
| Locator project id **is** this project's | adopt (`project-match`) |
| Locator project id is **another** project's | `project-mismatch` |
| No locator, dead pid, or two live claims | `unidentified` |

- `omega emulator` and `omega dev` count as `npm start`, and the stack of an end-to-end run counts as a test run's.
- Beside another test run the verb says so: `Another test run of this project is up (hosting 25002), with a database of its own: starting one for this run.` [What two runs share](#two-runs-at-once) stays apart.
- Nothing in the CLI's adoption decision aborts. An unadopted port means the run boots **its own** emulator, on [test ports](#the-ports-of-a-run).
- Separately, the pre-flight's own project-mismatch check reads the health endpoint's `projectId` alone, and aborts a run pointed at the wrong project with "Stop the other emulator first".
```
  Port 5001 belongs to project "project-a", not "project-b" — booting this project's own emulator on free ports.
  Port 5001 is in use by a listener that does not identify itself — booting this project's own emulator on free ports.
```

## The ports of a run

- An emulator the run boots takes ports of its own, 20,000 above the usual ones ([#1663](https://github.com/omegajs-dev/omega/issues/1663)). So `npm start` keeps its ports while tests run, and two brands can run their tests at once ([config.md](../shared/config.md#port-auto-allocation-n7)).
- The run prints them: `Test ports: auth 29099, functions 25001, hosting 25002 (npm start keeps the usual ones)`, with every port in it.
- A port the config's `ports` section pins stays where it is pinned. So a target's own ports go there: `omega test` puts the usual ones back in its `firebase.json`.
- An emulator the run adopts keeps the ports it has, so a suite never types a port. It reads `config.emulatorPorts` from [`emulator()`](#the-emulator-helpers), or `OMEGA_<NAME>_PORT`.

### Two runs at once

- **Two test runs of one target can run at the same time**, each with a database of its own. A run joins the stack of `npm start` alone.
- What a run and its backend hand each other carries the port of the stack's hub in its name, `OMEGA_HUB_PORT`: no two stacks on a computer have the same.

| File | What it holds |
|---|---|
| `.temp/test-emails-<hub port>.jsonl` | [The mails a test caught](#testing-mode-email-capture--how-a-test-reads-what-was-sent) |
| `.temp/test-mode-<hub port>.json` | Whether real services are asked ([extended mode](#extended-mode-test_extended_mode)) |
| `firebase.resolved-test-<hub port>.json` | The ports firebase-tools is to use. It stays when the stack has ended, with the text of `firebase.json` |

- **`dist/` is one for both.** A stage writes only what differs, so a second run of the same code changes nothing in it ([build-system.md](build-system.md#staged-dist-output)).
  - One exception: with a linked framework, an edit of it leaves a file of omega's own in `dist/`, `omega-reload-trigger.js`. The next stage removes that, so the functions of a stack the run joins load once more at its start.
- `.temp/ports-test.json` is the first run's. A second one gets its ports in its environment alone, and leaves that file as it is.
- **What still meets**: a target whose config pins its ports cannot run two at once, and the second stops and names the pin. Both write one `logs/test.log` and one `dist/emulator.log`, which the later start clears.

## The stack a suite resolves

A suite loads route handlers **in-process** (journey suites call them directly), so the `omega` its `emulator()` boots builds URLs from `OMEGA_*_PORT` exactly like a function worker does. The test command therefore hands the runner, and through it every suite process, the **resolved** port map (bumped ports and all) minus the `https` front: a suite carries no mkcert CA and talks plain http to the stack, hosting's internal port included.

Unset, those getters fell back to the classic defaults, and `omega emulator` puts the mkcert TLS proxy on classic 5002. The test provider's auto-webhook (`omega.getApiUrl()` in `routes/payments/intent/providers/test.js`) followed the proxy's plain-http 307 to https and died on the untrusted cert: every declined-winback and reactivation journey failed against a two-terminal HTTPS emulator while passing when `omega test` booted its own ([#291](https://github.com/omegajs-dev/omega/issues/291)).

## Cross-project API calls (single-emulator limitation)

Some routes fan out to **other @omega.js/backend backends** — e.g. a sponsorship submission on `itw-creative-works` publishes a guest post to `ultimate-jekyll`'s `POST /admin/posts`. Only **one** Firebase emulator can run locally at a time, so these cross-project calls **always hit the live deployed target**, even in test/dev mode.

This means:
- The target backend must be **deployed** with up-to-date code for extended tests to pass.
- Normal (non-extended) test mode **gates these calls** through `isCapturing(ctx)`, returning synthetic results. Extended mode makes the real call.
- You **cannot** test cross-project API calls against a local emulator. If the live target is down or has a bug, extended tests that depend on it will fail.

## Test Data Cleanup — at the START of every run

**Hard rule: all LOCAL cleanup happens BEFORE the suite runs, never after.** If a previous run was killed mid-execution (Ctrl-C, OOM, emulator crash), end-of-run cleanup would never fire and the next run would inherit polluted state — broken trial-eligibility checks, leftover dispute alerts, stale webhook docs, polluted marketing-provider lists. Pre-test cleanup makes every run idempotent regardless of how the last one died.

What the runner wipes pre-test (in [src/test/account-wipe.js](../../packages/backend/src/test/account-wipe.js) `deleteTestUsers()` and [src/test/seed.js](../../packages/backend/src/test/seed.js) `seed()`, which the verb's [pre-flight](#the-runner) calls):

1. **The ENTIRE emulator Firestore**: every top-level collection, flushed recursively (`flushEmulatorFirestore()` → `listCollections()` + `recursiveDelete()`). The emulator DB is 100% test data, so a full flush is the simplest correct clean slate, with no per-collection allowlist to maintain. It runs only past [the guard](#the-seed-guard) below, so it can never wipe a real project.
2. **Firebase Auth**: the project's whole auth store, cleared through the emulator's bulk clear, which fires no event.
   - A refused clear ends the run with its reason. Nothing else clears accounts: a `deleteUser()` fires `auth:on-delete`, which runs late on a cold emulator, in the middle of the new accounts.
   - The bulk-clear URL names a **project**, and the emulator answers `200` for a project it has never heard of, so the id comes from the admin app this process reads and writes through (`resolveWipeProjectId()`), never a default.
   - A `GCLOUD_PROJECT` that disagrees with it aborts the wipe, and so does having no id at all. The run's env carries `GCLOUD_PROJECT` from the same config the emulator booted with.
3. **Realtime Database**: the `_test` namespace removed in full (`admin.database().ref('_test').remove()`).

- **The reset ends before any account is created:**
  - The seed first waits for the auth functions: `waitForAuthTriggers()` ([src/test/account-create.js](../../packages/backend/src/test/account-create.js)) creates one throwaway account and waits up to 60 seconds for its record. The wipe then clears that account with the rest.
  - It creates each account in one try and deletes none, so no auth event of the reset is left to run.
  - The delete and recreate of one existing account is `recreateAccount()`, for `POST /test/reset-account` alone. Its waits ([the deletion's job](personal-data.md#how-the-deletion-runs) up to its first look, the new record, the sign-up's job) share 50 seconds, so a dead trigger's message reaches the caller before the hosting emulator ends the request at 60.
- After the wipe the seed ensures the **`meta/stats`** doc (required for on-create batch writes) and creates the accounts, then `test/_init.js`'s `setup()` reseeds fixtures into the empty DB.

### The seed guard

Under `omega test`, `omega dev` and `omega emulator` no backend code reads or writes the live project's Firestore, Auth, Realtime Database, Storage or Pub/Sub, so the seed and the wipe can only ever touch the local emulator. Pointing a process's firebase-admin at the emulator has one home, [src/test/emulator-admin.js](../../packages/backend/src/test/emulator-admin.js): `emulatorAdmin()` makes the app, and `pointAtEmulator()` first sets the process's hosts (`emulatorHostsEnv()`, [src/cli/utils/emulator-hosts.js](../../packages/backend/src/cli/utils/emulator-hosts.js)) and `GCLOUD_PROJECT`. The runner host takes the hosts from the verb's run env; the emulator verb's boot seed and the emulator target of `npx omega firestore` / `npx omega auth` (`initFirebase()`) call `pointAtEmulator()`.

- **One app, made for the emulator.** They get firebase-admin from `emulatorAdmin()`, which deletes any app an earlier step of the process opened (it may be bound to the real project) and makes one fresh default app on the emulator, its Realtime Database URL the emulator's (`emulatorDatabaseUrl()`).
- **Every host set.** One host var per emulated service from the resolved ports (`emulatorHostsEnv()`), an unconfigured service its classic port, so a client reaches loopback or nothing.
  - The same table (`EMULATED_SERVICES`) gives every boot its `--only` list, under `omega test`, `omega dev` and `omega emulator` alike, so a service that starts always has its address set.
  - Storage has two: `FIREBASE_STORAGE_EMULATOR_HOST` (`127.0.0.1:<port>`) for firebase-admin, and `STORAGE_EMULATOR_HOST` (`http://127.0.0.1:<port>`) for a plain `@google-cloud/storage` client. A test that uploads needs no guard of its own.
  - The boot hands its functions the same addresses (`stackEnv()`, [src/cli/utils/stack-env.js](../../packages/backend/src/cli/utils/stack-env.js)), so a service firebase.json leaves out, which firebase-tools never starts, answers nothing rather than going live.
  - **The npm of a stack gets no registry and does not retry** (`FIREBASE_NPM`, beside `stackEnv()`). firebase-tools asks npm for a newer `firebase-functions` on every load and stands still until it answers. A long wait loses the next Firestore event.
    - So a function that runs npm inside the emulator, or under `omega serve`, reaches no registry.
  - **firebase-tools reads the functions through a file, never over a port** (`FIREBASE_DISCOVERY`, beside `FIREBASE_NPM`), under `omega emulator`, `omega serve` and `omega deploy` alike. Without it, each read takes a random port from 8000 to 9000.
  - Each stack has a temp folder of its own (`oemu-<random>`), gone when the stack ends: firebase-tools deletes the uploads in its temp folder as it stops, and one shared by two stacks would take the other's.
  - A stack ended by force leaves its folder, and the next boot removes it once the hub file in it names a process that is gone. One with no hub file yet, or a running one's, is never touched.
- **The backup steps aside.** `POST /admin/backups` exports through a Google client that reads no emulator variable, so outside production it exports nothing and answers `{ skipped: true, reason }`.
- **What stays live.** `omega serve` runs no data emulator, so its functions reach the live project and its push notifications reach real devices; and a page that imports `firebase/storage` itself is not pointed at the emulator. FCM has no emulator, so the emulator [captures a push notification](#push-notifications-are-captured-too) in place of sending it.
- **No live credential in a test process.** An instance booted in a `testing` process outside the emulator and a cloud runtime, without `runnerHost`, refuses its Firebase init (`A test run never opens the live project: ...`) rather than load the brand's service account or `GOOGLE_APPLICATION_CREDENTIALS`; [`emulator()`](#the-emulator-helpers) boots it as a runner host.
- **The target checks are local-only.** They ride only `npx omega test` and `npx omega dev`, and no check ever reads or writes the live project: none opens a firebase-admin client, and the only commands they spawn are `firebase projects:list` and `gcloud --version`. A missing `firestore.indexes.json` takes the template, never the live set. Live work is `npx omega deploy` (it deploys the local `firestore.indexes.json`; the image store's rule is made by `npx omega manage --service=cloud`) and `npx omega indexes` (it pulls the live indexes down).
- **Each step checks its own clients.** Before a step deletes or writes, `assertEmulator()` reads the clients it is about to use, not only the env: the Firestore client must be bound to `FIRESTORE_EMULATOR_HOST`, Auth needs `FIREBASE_AUTH_EMULATOR_HOST`, the Realtime Database must sit on `FIREBASE_DATABASE_EMULATOR_HOST`, and the app must be one `emulatorAdmin()` made. A Firestore client made before the env was set stays bound to the real host, which is why the client is read.
- **A miss throws before any call**: `Seed refused: <what>, so a write would reach the real "<project>"; nothing was written`. Under `npx omega test` it ends the run before any suite.

### Personas (N6)

Every seeded account is a **persona** usable two ways: backend tests authenticate with its `api.privateKey` (`http.as('<id>')`), and a HUMAN or browser flow signs in with its email + the deterministic **`TEST_ACCOUNT_PASSWORD`** (`'omega-test-password'`, defined in [src/test/account-create.js](../../packages/backend/src/test/account-create.js)): boot the emulators, open an emulator-connected dev site, sign in as any persona. **`npx omega emulator` seeds personas automatically on boot** (`--no-seed` to skip; non-fatal on failure), via the same shared seed module the test runner uses ([src/test/seed.js](../../packages/backend/src/test/seed.js): wait for the auth functions → wipe → meta/stats → create accounts → order fixtures → fetch keys → `test/_init.js` hooks). The seed creates personas four at a time (`SEED_CONCURRENCY`, through devkit's `mapLimited`): the functions emulator spawns one runtime worker per in-flight auth trigger and never caps the pool, so a wider burst runs a CI runner out of memory. An account whose `auth:on-create` never completes within 60 seconds, the seed's own throwaway one first, aborts the whole seed with `auth:on-create never completed for <email>`, since a backend whose functions never loaded would otherwise seed "successfully"; under `npx omega test` that is the `Pre-flight accounts:` line, under `npx omega emulator` a warning. The test runner re-seeds at the start of every run regardless, so a long-running emulator always starts each test run from the same clean slate. Lifecycle states are first-class personas: `basic` (free), `premium-active` (paid), `premium-trialing` (mid-trial: active on the paid plan, nothing charged, its term ending exactly when the catalog's trial does), `premium-cancelling`, `premium-expired`/`refunded` (cancelled; `refunded` is the post-refund-webhook end state on the `test` provider), `premium-suspended`, `delete`/`delete-by-admin`. `usage-spread` is the one persona that deliberately carries a SPREAD rather than a single state ([#647](https://github.com/omegajs-dev/omega/issues/647), Ian's call): a usage card is only worth previewing beside its neighbours, so it holds one state per COUNTED feature the brand's own catalog defines (untouched, half spent, day cap hit, month cap hit, override credits), and each feature still tells exactly one story. The spread is resolved against the brand catalog like every other seed, never hand-typed (`resolveSeededUsage`), so a brand with fewer counted features simply seeds fewer cards. "Unauthed" needs no persona: that's `http.as('none')` or a signed-out browser. Payment flows get their own dedicated personas so the shared lifecycle ones stay clean (see [Test Account Isolation](#test-account-isolation-critical)): alongside the existing `journey-payments-*` set, `journey-payments-decline` (a first checkout that declines, seeded basic + active), `journey-payments-one-time-refund` (a one-time purchase bought then refunded), `journey-payments-abandoned` (opens a checkout and never finishes it; the persona exists to prove nothing is written), `journey-payments-dispute` (buys, then gets charged back), and `refund-no-order` (a paid subscriber pending cancellation whose subscription carries no `payment.orderId`, so the refund provider has to resolve the product from the subscription itself). For automated browser signin, mint a custom token for the persona's uid (admin SDK or `POST /user/token` as admin) and use the site's `?authCustomToken=` param / the client's `signInWithCustomToken`.

- **The seed makes each account the way a real one is made**, with the backend's own [`omega.createAccount()`](common-operations.md#make-an-account-from-code):

| Accounts | How they are made |
|---|---|
| The standing personas and the two of the Google picker | A `person`, then the browser's request with the terms ticked, and the job of the sign-up. The seed waits for that job, then lays the plan, the role or the usage on top |
| The accounts of the sign-up suites (`signup-accounts.js`) | A `person` and nothing more, neither agreed nor finished: signing up is what those suites test |
| Every other one, and a project's own from `test/_init.js` | A `service`: whole and agreed at once |

- A persona's sign-up mails nothing and queues nothing, in any mode: its mails are marked as sent before the job runs.
- A sign-up job that never completes ends the seed like a dead trigger does, with `The sign-up job of <email> never completed`.

**A persona that holds a paid plan is one that BOUGHT it** ([#263](https://github.com/omegajs-dev/omega/issues/263)). Its seed is resolved against the brand catalog, never hand-typed: `subscription.payment` carries the price and cadence `config.payment.products[].unitAmount` lists for that plan, and the brand's currency, a live term expires at the end of the billing cycle it is on rather than a decade out, and a seed naming `payment.orderId` gets the matching `payments-orders` document stood up at seed time: the fixture the test cancel provider reads the plan off, the test webhook library rebuilds a provider subscription from, and the per-owner trial-eligibility query counts. One definition builds it everywhere (`buildOrderFixture`/`seedOrderFixture` in [src/test/order-fixtures.js](../../packages/backend/src/test/order-fixtures.js)): the boot seed, the flows lane, and the per-persona dev reset (`POST /test/reset-account`) all write the same record, and a project's own `test/_init.js` personas are seeded on the same terms, so a consumer persona naming an `orderId` gets its order too. A persona that bought nothing (`basic`, `journey-flows-trial`, the signup/consent set) stays deliberately hollow: any subscription order in its name would disqualify it from the trial its journey exists to prove.

### Marketing-provider cleanup

Test signups never reach SendGrid + Beehiiv. The validation pipeline (`src/omega/libraries/email/validation.js`) blocks all `_test.*` emails at the marketing-library layer via the `/^_test\.(?!allow_)/` pattern in `blocked-local-patterns.js`.

The single exception is the `_test.allow_*` prefix. Two long-lived test accounts (`_test.allow_consent-granted@...` and `_test.allow_consent-declined@...`) intentionally round-trip through SendGrid + Beehiiv as the live-provider integration sentinels. They are exercised by `test/email/marketing/consent-lifecycle.test.js`, which manages its own setup, assertions, and teardown.

All cleanup follows the start-only rule. No trailing-cleanup exception.

### When adding a new test that writes data

Nothing to register — the **entire emulator Firestore is flushed before every run**, so any collection a test writes starts empty next run automatically. If a test needs a fixture to exist (e.g. a brand doc) before the suite runs, seed it in `test/_init.js`'s `setup()` (it runs after the flush). Realtime Database test data should live under `_test/...` (that namespace is wiped pre-run).

### Within-run state isolation is different

Per-test cleanup is still appropriate when a test sets up DB state that would pollute a **later test in the same run** — e.g. a `try/finally` that removes a fixture so the next sibling test sees a clean slate. Those stay in the test. They are *intra-run* state management, not *next-run* cleanup, and the distinction matters.

The rule: **never put cleanup at the END of a test file or suite for the purpose of preparing the next run** — for LOCAL state. The pre-test full flush already guarantees a clean slate. (The third-party provider exception lives in the runner's post-suite hook, not in individual tests.)

## `test/_init.js` — pre-test lifecycle hook

The verb loads an optional `test/_init.js` from **both** test roots (@omega.js/backend core, `<backend>/test/_init.js`, and the consumer project, `<projectDir>/test/_init.js`) through devkit's one loader (`@omega.js/devkit/test/init-hooks`), and runs it once in its own process before the runner starts (it is NOT itself a suite: without the `.test.js` suffix the kit never finds it). Same contract for both roots, and the same one desktop, extension and web read, so framework and consumer authors write the identical file. Because the entire emulator Firestore is flushed each run, there are **no collection lists to declare**: `_init.js` only declares accounts and reseeds fixtures.

The file **is an ES module whose one default export is a factory**, `export default ({ projectRoot, config, omega, ctx }) => ({ accounts?, setup?(ctx) })`, synchronous (a factory that returns a promise stops the run), called once with the project root, the resolved config, the real instance and a real `Context` on it, and returning the hook object. (The factory form lets a project compute its accounts/fixtures from config. Under `npx omega test` it receives all four; the emulator verb's boot seed passes `config` alone, and the dev palette's roster `config` and `omega`.) It may declare:

- `accounts`: array of extra test accounts to create alongside the built-in ones (admin/basic/premium-*/journey-*), so this project has a user for each lifecycle it exercises. Each entry is `{ id, uid, email, palette, properties }` (email may use the `{domain}` placeholder, which resolves to the brand's HOST — `brand.url`'s hostname, the one derivation the dev palette signs in on; `properties` is merged into the user doc after `auth:on-create`). These accounts are created, fetched (privateKeys), and deleted on the same path as the built-ins, and show up in the `accounts` map that tests and `setup()` receive. A project account may override a built-in one by reusing its `id`. A `palette: '<Label>'` label offers the persona in the dev palette's account switcher, exactly like a built-in one — `GET /test/roster` reads both halves of the seed ([#712](https://github.com/omegajs-dev/omega/issues/712)); an account without a label is machinery and stays off the palette's roster. The functions process reads the file once and remembers what it got — a CHANGED persona has to be re-seeded to exist at all, which is an emulator restart — but a read that FAILED is never remembered ([#733](https://github.com/omegajs-dev/omega/issues/733)): a broken `_init.js` logs its error, serves an empty project half, and is tried again on the next roster request. A file that does not parse is read again once fixed. Every other failure takes an emulator restart after the fix, since Node holds the module for the process: the file throws while it loads, has the wrong form, or its factory throws or returns nothing.
- `async setup({ projectRoot, admin, config, accounts, omega, ctx })`: seed fixtures (e.g. a brand doc) into the freshly-flushed DB, AFTER the clean slate + account creation. `accounts` is available so fixtures can reference a test uid. Use real ids that mirror production shape (no `_test-` prefix needed: the whole DB is wiped each run). Each root's `setup` runs once, framework root first. The context it receives is built once per run, before the first setup, whether or not any `_init.js` has a `setup`: that build is the [pre-flight](#the-runner) (health check, seed), so it runs once up front, and a failed pre-flight is one error line, not one failure per case. On a custom-server backend nothing is seeded and `setup` runs with `accounts: null`, so a setup that reads accounts guards on `null`.

**A broken hook fails the run.** A file that throws on load, is of the wrong form, whose factory throws, returns a promise or returns a non-object, or whose `setup` throws, stops the run before any suite: the verb prints one line naming the file and the cause, and the run exits 1. The roster above is the one reader that serves an empty project half instead.

- The wrong form is a `module.exports` file, or a default export that is not a function: `<file> was refused: <file> must be an ES module with one default export (export default (...) => ({ ... }))`.

An account without a `palette` label stays out of the palette's roster, but a suite can still reach it: `GET /test/roster?machinery=true` on a backend running as `testing` (every emulator run) offers every seeded account, which is how each sign-in lane finds its own persona ([docs/shared/testing.md](../shared/testing.md), [#904](https://github.com/omegajs-dev/omega/issues/904)).

There is **no `cleanup` hook**: the entire emulator Firestore is flushed before every run and each test cleans up after itself, so there is nothing project-level to tear down.

```javascript
// <projectDir>/test/_init.js
export default ({ config }) => ({
  // One account per lifecycle this project needs. Created alongside the built-ins.
  accounts: [
    { id: 'shop-owner', uid: '_test-shop-owner', email: '_test.shop-owner@{domain}', properties: { roles: {} } },
  ],

  // The entire emulator Firestore is flushed before each run, so just reseed.
  async setup({ admin, accounts }) {
    await admin.firestore().doc('brands/ultimate-jekyll').set({
      id: 'ultimate-jekyll',
      brand: { id: 'ultimate-jekyll', name: 'Ultimate Jekyll', url: 'https://ultimate-jekyll.itwcreativeworks.com' },
      owner: accounts['shop-owner'].uid,
      sponsorships: { prices: { 'guest-post': 50, 'link-insertion': 30 } },
    });
  },
});
```

### What a hook finds on `process.env`

- **Under both verbs**: the emulator's host variables (`FIRESTORE_EMULATOR_HOST` and the rest) and `GCLOUD_PROJECT`.
- **Under `npx omega test`**: the whole run env besides, which is the resolved `OMEGA_<NAME>_PORT` map without the TLS front and an opened lane's own variables.
- **Under the emulator verb's boot seed**: nothing more is set for the hook (`pointAtEmulator()`). The port map is published on the command's env, TLS front included, so a hook sees it only where that env is `process.env`, as in a verb you type.
- A hook that needs a port reads it from its `config` under `npx omega test` (`config.emulatorPorts`), never from a variable both verbs do not set.

## Extended Mode (`TEST_EXTENDED_MODE`)

`TEST_EXTENDED_MODE` is the **shared, unprefixed** extended-mode switch standardized across all four frameworks. It opts **in** to REAL external services (off by default). The CLI shorthand `--extended` sets it for you, so `npx omega test --extended` is equivalent to `TEST_EXTENDED_MODE=true npx omega test`. Either form works; the flag is just sugar over the env var.

Several routes/handlers skip external API calls (Beehiiv, Stripe webhooks, dispute handlers, marketing libraries) when `TEST_EXTENDED_MODE` is unset in the instance's env, so unit tests don't fire real webhook side effects. Transactional email is the one that no longer SKIPS: it is built, rendered and [captured](#testing-mode-email-capture--how-a-test-reads-what-was-sent) instead of delivered, which is what makes an email assertable offline ([#774](https://github.com/omegajs-dev/omega/issues/774)). Set the flag (or pass `--extended`) to opt **in** to real delivery and the rest of those side effects for a full end-to-end run.

- Four things stay off in extended mode, since each would go public or reach a brand's real subscribers:
  - an AI-written article is written for real and never published ([ghostii.md](ghostii.md#architecture));
  - a newsletter is written for real, its post is a draft, and its files are never uploaded ([marketing-campaigns.md](marketing-campaigns.md#asset-hosting-production-cron-flow));
  - a SendGrid campaign is sent for real, to one made-up address, whatever audience it asked for ([marketing-campaigns.md](marketing-campaigns.md#test-mode));
  - the monthly prune of a brand's contacts does nothing ([marketing-campaigns.md](marketing-campaigns.md#contact-pruning)).

**@omega.js/backend propagates the mode to BOTH spawned environments, the distinctive @omega.js/backend detail.** The mode reaches (1) the **kit's runner and every suite process** (`runScopes` hands them the command's env, so `TEST_EXTENDED_MODE` carries through) AND (2) the **running emulator's function workers** (via the stack's own [`.temp/test-mode-<hub port>.json`](#two-runs-at-once), written by `src/test/utils/test-mode-file.js`, allowlisted in `SYNCED_ENV_KEYS`). That's why a single `--extended` on the test command flips both the runner's in-source gates and the live emulator without restarting it.

The marketing library gates at the SSOT level: `Marketing.add()`, `Marketing.sync()`, and `Marketing.remove()` each answer `{}` when `isCapturing(ctx)` says so, before touching any provider. Callers (auth `onDelete`, webhook providers, contact-delete route) inherit the gate for free: do NOT rely on a per-caller guard for provider safety; add the gate to the library method itself when introducing a new provider-touching method.

- **Live sync: no env coordination across terminals.** The flag flows by itself from the test command to the running emulator, through a small file of that stack, `<projectRoot>/.temp/test-mode-<hub port>.json`. So you set it on **the test command** alone, and the emulator follows.
  - Each start of a stack writes the file once its ports are known, before firebase-tools starts, and so does a test command that joins one.
  - A stack somebody started by hand with firebase-tools has no `OMEGA_HUB_PORT`, so `--extended` does not reach its functions. Start `npx omega emulator` in its place.
  - The emulator's function workers follow it through [omega's one watcher](../devkit/index.md#the-one-file-watcher) and change `TEST_EXTENDED_MODE` in their instance's env (`process.env`) in place, about half a second later at the latest.

```bash
# Terminal 1 — start once, leave running. NO flag needed.
npx omega emulator

# Terminal 2 — toggle freely between runs:
npx omega test --extended ...                 # runs in extended mode (--extended sets TEST_EXTENDED_MODE)
TEST_EXTENDED_MODE=true npx omega test ...    # identical — the env-var form
npx omega test ...                            # runs in normal mode
npx omega test --extended ...                 # back to extended
```

The emulator log shows each flip, e.g.:

```
[test-mode] resolved TEST_EXTENDED_MODE=false (file present)   ← worker boot
[test-mode] flip TEST_EXTENDED_MODE: (unset) → true            ← test --extended fired
[test-mode] flip TEST_EXTENDED_MODE: true → (unset)            ← test (no flag) fired
```

The test command also confirms the mode in its own output (`Test mode: extended (real external APIs)` pre-flight, `Mode: extended (real external APIs)` after the health check) and, when extended, prints the shared extended-mode headline (`⚠️ WARNING: TEST_EXTENDED_MODE IS TRUE ⚠️`) with backend's own detail lines under it (real emails, real external API calls). The runner's old "TEST_EXTENDED_MODE mismatch" warning is gone — mismatch is impossible by construction.

**Allowlist.** Only env vars listed in `SYNCED_ENV_KEYS` (`src/test/utils/test-mode-file.js`) flow through. Today: `TEST_EXTENDED_MODE`. Add a key there to make a new env var live-syncable across terminals. The allowlist exists to prevent accidentally syncing process-specific vars (`FIRESTORE_EMULATOR_HOST`) or sensitive ones (API keys).

**Preferred flow: set the flag on the test command.** Every `npx omega test` that joins the emulator writes the mode it was called with, and the emulator follows live. This is the recommended pattern: start the emulator once with no flag, leave it running, control the mode from your test invocations.

```bash
# Recommended
npx omega emulator                                # boots in normal mode
npx omega test --extended ...                      # flips emulator to extended (or: TEST_EXTENDED_MODE=true npx omega test ...)
npx omega test ...                                 # flips emulator back to normal
```

**Also supported: set the flag on the emulator command.** This still works as a boot default — the emulator command writes the file with whatever it was started with, so the very first test run (before any `npx omega test` overrides it) sees that mode. Useful if you want to inspect the emulator in a particular mode before firing any tests, or if you script the emulator boot from CI. Just know that the next test command overrides whatever you set here.

```bash
# Also works (boot default — overridden by next test command)
TEST_EXTENDED_MODE=true npx omega emulator        # boots in extended mode
npx omega test ...                                 # ← this still flips it back to normal
```

## Testing-mode email capture — how a test reads what was sent

Extended mode's counterpart: **outside** extended mode, `Transactional.send()` does not call SendGrid at all — it RECORDS the email it built and returns `{ status: 'captured' }` ([#774](https://github.com/omegajs-dev/omega/issues/774)). The seam sits past `build()`, so the brand, the recipients, the template data and the MJML render are the real ones: a template that throws fails a test instead of reaching production. No caller gates itself on `ctx.isTesting()` around a send any more; the seam decides for all of them.

- The store is `<projectDir>/.temp/test-emails-<hub port>.jsonl`, one JSON record per line, [one for each stack](#two-runs-at-once). Where no stack is up, it is `test-emails.jsonl`.
- Each suite's `emulator()` and the emulator's function workers run from `<projectDir>/dist` and know the hub's port, so both write and read the ONE store.

Full rationale: the module header on [src/test/utils/email-capture.js](../../packages/backend/src/test/utils/email-capture.js), and [email-system.md](email-system.md#testing) § Testing.

```javascript
const capture = require('../../dist/test/utils/email-capture.js');

// Clear BEFORE the act, so what you read back is your own
capture.clearCaptured(omega);

await http.as('signup-emails').post('omega/user/activity', { consent });
// The job of the sign-up sends them: wait until users-signups/{uid} reads `completed`

const sent = capture.readCaptured(omega);
// [{ to: ['ada@example.com'], template: 'card', subject: 'Welcome to …!', summary: '…', sendAt: null }]
```

| Field | What it is |
|---|---|
| `to` | Every recipient address the built email carried, in order |
| `template` | The template that rendered it, after the legacy-name shim |
| `subject` | The subject line |
| `summary` | The rendered body reduced to visible text (tags stripped, entities decoded, whitespace collapsed, capped) — where a test finds the product name, the totals, the greeting |
| `sendAt` | The scheduled UNIX second, or `null` for an immediate send |

Two things the capture is NOT. A send scheduled past `SEND_AT_LIMIT` (71 hours) never reaches the seam — it goes to the `emails-queue` collection, and a test asserts it there. And extended mode is untouched: `--extended` still delivers real mail, so nothing about the capture lane changes what the extended suites do.

A handler that mails ends once its mail is out, the payment transitions among them. A case that calls one awaits it and then looks, with no poll: [test/events/payments/transition-order-emails.test.js](../../packages/backend/test/events/payments/transition-order-emails.test.js).

### Push notifications are captured too

- `notification.send()` asks the same gate (`isCapturing()`) right before it would call FCM, so the admin route, the guest-post route (`POST /handler/post`) and a push campaign all get it.
- **Captured**: `omega emulator`, `omega dev` and every `omega test` run. **Sent**: under `--extended`, under `omega serve` and in production.
- Everything before the send is real: the payload, the filters and the token reads.
- The answer counts the tokens in `captured`, beside `sent` (0 on a captured run), and the log says `Captured batch #<n>`. Nothing is written to the email store.
- The answer also carries `subscribers` (the tokens the send was for), `batches`, `deleted` (the dead tokens cleaned) and, only when a batch, the lone token or the token read failed, `error` with the first failure's message.
- A captured token keeps its record: only FCM's own answer marks a token bad and deletes it.
- **`omega.push.send()`, to a phone app at Apple, asks the same gate.** A captured run answers `{ ok: false, refused: null, reason: null, captured: true }` for each message.
  - A call that names a server of its own in `origins` sends there on a captured run too. `apnsServer()` of `@omega.js/devkit/test/apns-server` is one, and `mintPushKey()` beside it makes a key ([test/runtime/push.test.js](../../packages/backend/test/runtime/push.test.js)).
- A framework suite that must reach the send takes `ownPush({ docs, google })` ([test/lib/_own-push.js](../../packages/backend/test/lib/_own-push.js)): a real instance and ctx that deliver, with Google's answer alone the case's own.

## Log Files

The verb tees its whole run to `logs/test.log` at the target root: its setup lines, the port summary, the emulator boot, and the kit's runner's output, which flows through the verb's own streams. That is the one test log; the runner writes none of its own. An emulator the run starts also keeps its own `dist/emulator.log`. Full reference (file table, the `dist/` location exception, `production.log`): [logging.md](logging.md).

## Opt-in lanes (`--lane=`)

A LANE is a suite that needs something the default run must never depend on: credentials, the network, an external CLI. It is off by default and stays off — `npx omega test --lane=<name>` is the only way in, and a lane that cannot satisfy its gate prints **one line** saying which condition failed and exits clean. A skipped lane is a normal outcome, not a failure.

- Lanes are unreachable by anything else: the lane list's one home is `declaredLanes()` in `src/utils/test-lanes.js`, read from the package's `omega.testLanes` through devkit's `./test/declared-lanes`.
- A name the framework does not declare is refused before the run tees, stages or boots, `Unknown lane "<name>" (lanes: stripe-live)`, and exit 1: the verb hands `declaredLanes()` to `readTestArgs`, whose refusal every framework's verb prints (devkit's `unknownLane`).
- An opened lane names itself in `OMEGA_TEST_LANE` for the runner and every suite; its one home is `LANE_ENV` in devkit's `./test/declared-lanes`, and a suite reads it off the door (`const { LANE_ENV } = require('@omega.js/backend/test')`).
- A lane's suites are the framework's, under `test/<lane>/`, so an opened lane starts the runner in the package with `test/<lane>` added to the paths, beside any typed ones.
  - In a consumer the package is the installed copy, and the kit's runner takes no path outside the folder it starts in, so a typed path into the target's own suites is refused before the target checks, so nothing is scaffolded or healed: one line naming the path to run in its own `omega test`, and exit 1.
- An opened lane comes up around the suites on every run path, an adopted emulator, a booted one and a custom-server backend alike: its fixtures and forwarder start against the run's resolved ports, its vars reach the runner, and the forwarder stops when the suites end, pass or fail.
- The self-test's bare run leaves every `test/<lane>/` out, and a lane suite skips each case unless its own lane opened (`OMEGA_TEST_LANE`), so a path naming one runs nothing real.

**How a lane differs from `--extended`:** extended mode is a *mode* — it lets the SAME suites make real calls. A lane is a *set of suites* that exist only for the real thing, plus the gate deciding whether they may run at all.

### `--lane=stripe-live`

Runs the payment pipeline against REAL Stripe test-mode events: real objects in a test account, real deliveries, forwarded into the local emulator by `stripe listen`.

The gate, in order — any failure is one skip line:

1. A Stripe secret resolves through the ONE env reader (`src/omega/libraries/env.js`). A test lane composes its `.env` from the base plus `.env.testing` ([#586](https://github.com/omegajs-dev/omega/issues/586)), so the TEST credential goes in that overlay under the plain `STRIPE_SECRET_KEY` name.
2. That secret is **test-shaped** (`sk_test_`). Nothing upstream vets the value — the env reader hands back whatever the resolved cascade holds — so this gate is the ONLY thing standing between the lane and a live account, and it refuses everything that is not an `sk_test_`: a live key, a restricted key, a publishable key, a paste of the wrong line.
3. The **Stripe CLI** is installed, because the forwarding and the event triggers are its job.

```bash
# In a brand's backend target, with STRIPE_SECRET_KEY="sk_test_…" in .env.testing:
npx omega test --lane=stripe-live
```

What the lane does on the way in: creates the Stripe products and prices the brand's catalogue needs, **idempotently** and tagged `metadata.omega_lane`, so a rerun reuses the first run's objects. The fixtures match on interval + amount + currency because that is all `resolvePriceId()` matches on: a config that has drifted from the account fails here rather than at a customer's checkout. Then it starts `stripe listen --latest --forward-to <hosting>/omega/payments/webhook?provider=stripe&key=<OMEGA_WEBHOOK_KEY>` and waits for the CLI's own ready line before firing anything, so no trigger can land before the tunnel exists.

**Nothing prints a secret.** The gate's refusals name the KEY and the fix; the CLI's ready line carries a signing secret nothing here reads, and it is held back from the forwarder's own output.

The gate and the fixture plan are pure functions with their own offline suite (`test/commands/test/stripe-live-lane.test.js`), so the safety property is proven on every normal run without an account, a CLI, or the network.

## Test Locations

- **@omega.js/backend core tests:** `test/` (in the framework repo), in folders named for what they test, so `npm test -- test/routes/payments/*` runs one part ([the rule](../shared/testing.md#mirrored-suite-shape)). The top folders:
  - the surfaces: `routes/`, `events/`, `rules/`, `mcp/`, `email/`;
  - the libraries: `ai/`, `analytics/`, `content/`, `payments/`, `pipeline/`, `runtime/`, `security/`, `user/`;
  - the verbs and the target: `commands/` (with `deploy/`, `emulator/`, `firestore/`, `migrate/` and `test/`), `scaffold/` and `package/`;
  - the run itself: `boot/` (the boot alone: [test-boot-layer.md](test-boot-layer.md)), `runner/` and the opt-in `stripe-live/` lane.
  - Support, not suites: `test/lib/` (helpers) and `test/fixtures/` (fixtures).
- **Project tests:** `test/` at the target root, beside `src/`
  - Of the [suites a new target starts with](index.md#test-framework), the two that read `firebase.json` read it as JSON5, so comments are fine in it.

**Mirror the source path so a test reads like what it tests.** Route tests live under `test/routes/<route-path>/<concern>.test.js`, mirroring `src/routes/<route-path>/`, e.g. `src/routes/write/article/` → `test/routes/write/article/generate.test.js`, `src/routes/sponsorship/post.js` → `test/routes/sponsorship/post.test.js`. Split each route into **one file per concern** under its mirrored dir (`test/routes/sponsorship/post.test.js`, `.../manual-validation.test.js`), never one giant `test/test.js`. A path runs a folder or a file, so the split also drives a path run: `npx omega test test/routes/write` runs a whole route's tests, `test/routes/write/markdown.test.js` one concern.

**The `.test.js` suffix IS discovery:** the runner only picks up files ending in `.test.js` (the mirrored suite shape shared by every OMEGA package — monorepo `docs/shared/testing.md`). A `.js` file under `test/` without the suffix is support code, never a test, and never runs.

**The underscore convention:** the runner skips a `_`-prefixed file or folder at any depth under `test/`, so a project's own `test/` may keep a helper beside the suites that use it (`test/routes/_shared-utils.js`). In this package a helper goes in `test/lib/` and a fixture in `test/fixtures/`. The verb still loads `test/_init.js` as the lifecycle hook. Desktop, extension and web follow the same convention.

## The shape of a suite

- A suite is a CommonJS `*.test.js` that registers its cases with `describe` and `test` from the test door, `@omega.js/backend/test`, and checks with Node's own `node:assert/strict` (`const assert = require('node:assert/strict');`). The framework's own suites take the same door.
- **Require the door at the top of the file**: `emulator()` hangs its file-end hook from the context the door loaded in.
- **The door passes on everything `@omega.js/devkit/test` exports**: Node's `describe`, `test`, `before`, `after`, the kit's helpers (`mkTmp`, `run`, a case's `t.waitFor`) and devkit's (`steps`, `assertSuccess`, `assertError`, `ownEnv`, the rest: [devkit/index.md](../devkit/index.md#test-modules-srctest)). It adds `emulator()` and `LANE_ENV`.
- **The door ships its types**, so an editor completes every word it hands out, with `require` and with `import`, the `emulator()` helpers included (`omega`, `ctx` and `config` are untyped).
  - It checks them too, a wrong argument an error as you type, in a file with `// @ts-check` on line 1 or a project with `checkJs` on.
  - Both need `@types/node` 22 or later, whose types the case functions keep.
- A case's own tools are Node's: `t.skip(reason)`, `t.after(fn)`, `t.waitFor(...)`, and the `timeout` and `skip` options of `test` and `describe`; shared state between cases is a variable in the file; a once-per-file setup is a `before` or `after` hook.
- **A file whose cases are steps of one flow wraps each with `steps()`**: once a step fails, every later step skips with `an earlier step failed`, and a step that skips itself at run time stops the flow with its reason.
- A file run alone (`node <file>`) registers its cases, but `emulator()` throws there: a suite that calls it runs under `npx omega test`, which writes the facts it reads.

```javascript
// test/routes/notes.test.js
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');

describe('POST /notes', () => {
  test('rejects-a-signed-out-caller', async () => {
    const { http } = await emulator();
    assertError(await http.as('none').post('notes', { text: 'hi' }), 401);
  });

  test('stores-the-note', async () => {
    const { http, firestore, accounts } = await emulator();
    const response = await http.as('basic').post('notes', { text: 'hi' });
    assertSuccess(response, 'the note should be stored');
    const doc = await firestore.get(`notes/${response.data.id}`);
    assert.equal(doc.owner, accounts.basic.uid);
  });
});
```

A flow of dependent steps:

```javascript
const assert = require('node:assert/strict');
const { describe, test, emulator, steps } = require('@omega.js/backend/test');

describe('Submission lifecycle', () => {
  const step = steps();
  let id; // shared by the steps

  test('creates', step(async () => {
    const { http } = await emulator();
    id = (await http.as('basic').post('submissions', { name: 'One' })).data.id;
  }));

  test('reads-it-back', step(async () => {
    const { firestore } = await emulator();
    assert.ok(await firestore.get(`submissions/${id}`));
  }));
});
```

## The emulator helpers

`await emulator()` answers the run's helpers, built once per file process from the facts `omega test` wrote ([src/test/emulator.js](../../packages/backend/src/test/emulator.js)):

| Helper | Description |
|----------|-------------|
| `http` | HTTP client: sends requests to the hosting emulator as-is (see [HTTP Routing](#http-routing)); unsigned, and `http.as('<persona>')` signs in (see [Auth Levels](#auth-levels)) |
| `accounts` | The seeded test accounts `{ basic, admin, premium-active, ... }`, the `test/_init.js` ones included; `null` on a custom-server backend |
| `firestore` | Direct admin DB access (`get`, `set`, `delete`, `exists`), which bypasses security rules |
| `rules` | Firestore **rules** testing client: `rules.asAccount(id)` returns a DB scoped to that user's auth, `rules.expectSuccess(op)` / `rules.expectFailure(op)` assert rule outcomes (see [Rules Tests](#rules-tests)); `null` on a custom-server backend |
| `config` | Test configuration: `config.apiUrl` is the base URL of the lane THIS run booted (the resolved hosting port, not a literal), so a suite that fetches directly instead of through `http` builds its URL from it |
| `omega` | The real booted @omega.js/backend instance (`omega.email`, `omega.utilities`, `omega.firebase.admin`), booted as a runner host on the staged `dist/` |
| `ctx` | A real `Context` on that instance (`ctx.ai`, `ctx.email`, `ctx.getEnvironment()`) |
| `admin` | The Firebase Admin SDK, pointed at the run's emulator |
| `cron` | `await cron.run(functionName)`: runs a scheduled function over the web, as Cloud Scheduler calls it, and settles when the run has ended. It rejects naming a function that does not answer 200. A job that fails inside the run is a line of the emulator's log, as in production |
| `jobs` | `await jobs.run(name, data, { uid, files })`: runs a [background job](background-jobs.md#in-a-test)'s file once in the suite's own process, and answers what a page would get at its end. It counts no use |
| `payments` | Product metadata resolved once from the brand config: `payments.products[id]`, with its first price as `unitAmount` and `frequency`, and `payments.stripeProductIds` |

- The instance boots as a runner host, `initialize({ runnerHost: true })`: config and the services load, and the Firebase init, the function wiring, the server and Sentry stay off ([src/test/runner-host.js](../../packages/backend/src/test/runner-host.js)).
- **Each file ends what it opened**: the file's rules context and its firebase-admin apps end with the file, pass or fail.
- Outside `npx omega test` (no `OMEGA_TEST_RUN`), `emulator()` throws naming the verb.

### The connect trap

- `emulator()` arms the connect trap in each suite process, and the verb arms it in its own before the `test/_init.js` setups (devkit's [src/test/connect-trap.js](../../packages/devkit/src/test/connect-trap.js), which every app of a desktop run loads too).
- A TCP connect or DNS lookup to any host but this machine (`127.0.0.1`, `::1`, `localhost`, `0.0.0.0`, `::`) throws `CONNECT_TRAP`, so a suite can never reach the real project with whatever credentials the environment carries; the emulator on loopback stays reachable.
- It is off under `--extended` (`TEST_EXTENDED_MODE`) and under an opened lane (`OMEGA_TEST_LANE`), which exist to reach real services.
- The shipped `test/unit/socket-free.test.js` proves the trap is armed and refuses. It is the framework's: every verb rewrites it to the shipped copy, so a brand never runs an older check.

## HTTP Routing

The `http` client sends requests directly to the hosting emulator (`config.apiUrl` — classically `http://localhost:5002`, but whatever port THIS lane resolved) with no magic prefix. The route string you pass becomes the URL path as-is — the hosting emulator's `firebase.json` rewrites handle routing to the correct Cloud Function.

```javascript
// @omega.js/backend built-in routes — go through omega_api via firebase.json rewrite
http.post('omega/payments/intent', { ... })
http.as('admin').get('omega/admin/stats')
http.as('none').post('omega/marketing/webhook?provider=sendgrid&key=...', [...])

// Consumer project routes — go to their own Cloud Functions via firebase.json rewrites
http.post('projects', { name: 'My Project' })
http.get('sender-accounts', { projectId: 'abc' })
http.as('none').post('webhooks', { event: 'reply', campaignId: '...' })
```

@omega.js/backend routes live under `/omega/*` — always include that prefix. Consumer routes use whatever path is in their `firebase.json` rewrites — no prefix needed.

## Checks

```javascript
assert.ok(value, message)                      // Truthy
assert.equal(a, b, message)                    // Strict equality (Object.is)
assert.notEqual(a, b, message)                 // Not equal
assert.deepEqual(a, b, message)                // Strict deep equality
assert.match(text, /regex/, message)           // Regex match
assertSuccess(response, message)               // Response success
assertError(response, 401, message)            // Response error, with its status when given
assert.ok(value >= min && value <= max)        // A number range
assert.fail(message)                           // Explicit fail
await assert.rejects(promise, /x/)             // Rejection
```

- `assert` is Node's `node:assert/strict`, so `equal` and `deepEqual` are the strict forms.
- `assertSuccess(response, message?)` and `assertError(response, status?, message?)` come from the door: they check omega's own response shape, a `success` flag and, for an error, its `status` when given.

## Auth Levels

- `http` alone is signed out. `http.as('<persona>')` signs in: `admin` (the admin key), `user` (the basic account), any seeded account id (`basic`, `premium-active`, `premium-expired`, a `test/_init.js` account), or `none`.
- An id no account was seeded for throws at once, `Unknown persona "<id>" (personas: …)` naming the ids that would answer, so a typo never passes a case that expects a signed-out answer.
- A seeded id whose private key the seed could not read (no user doc, or no key on it) throws at once too, naming the persona, rather than sign in as nobody.
- The `rules` client's `asAccount()` refuses an unseeded id the same way.

## Email Tests (`test/email/`)

All email tests live under `test/email/`, mirroring `src/omega/libraries/email/`. The pipeline was unified under MJML: all templates are rendered server-side (no SendGrid dynamic templates).

| Test file | What it tests | Extended? |
|---|---|---|
| `content/templates.test.js` | MJML rendering for card/plain/order/feedback | No |
| `content/link-values.test.js` | The values of every link in a finished mail and newsletter | No |
| `content/utm-config.test.js` | The `utm_` values a brand's config sets, turns off or leaves to omega, on every kind of mail | No |
| `content/brand-color.test.js` | The color of every email's button, links and brand name, from `brand.color` or omega's own | No |
| `transactional/testing-capture.test.js` | The [testing-mode capture](#testing-mode-email-capture--how-a-test-reads-what-was-sent): the gate, the store, the summary, and the mailer's seam | No |
| `transactional/library.test.js` | Transactional email building (output shape assertions) | No |
| `validation/rules.test.js` | Email format/disposable/corporate/local-part/typo/dns checks | No |
| `transactional/send.test.js` | Single transactional send via SendGrid | Yes |
| `campaigns/send.test.js` | One real campaign, and the clear that leaves nothing of it at SendGrid ([below](#a-live-campaign)) | Only its two live cases |
| `campaigns/test-address.test.js` | Where a test campaign goes, at SendGrid and at Beehiiv, on a testing run and off it | No |
| `campaigns/provider-off.test.js` | A due campaign or newsletter whose roles are off, and one of omega's own whose `recurring` switch is: nothing is written or asked, and the reason names the line or the key. A campaign that names no list goes out through SendGrid alone | No |
| `campaigns/recurring.test.js` | Which of omega's own campaigns a run makes and puts right, by their switches, and what a run of the AI newsletter leaves | Only its live run |
| `transactional/feedback-and-plain-send.test.js` | Feedback + plain template visual test sends | Yes |
| `newsletter/templates.test.js` | Newsletter MJML rendering | No |
| `newsletter/theme.test.js` | The newsletter's colors: from `brand.color`, from a written theme, or omega's own | No |
| `newsletter/generate.test.js` | Full AI newsletter generation (5min timeout) | Yes |
| `newsletter/image-host.test.js` | Where a newsletter's files go: the public assets repo in production, nowhere on a testing run | Only the upload to the live test repo |
| `marketing/contact-lifecycle.test.js` | Contact lifecycle (add/sync/remove) | Yes |
| `marketing/consent-lifecycle.test.js` | Consent webhook round-trip | Yes |

- **The campaign suites share one harness**, `test/lib/_campaign-harness.js`. `fakeProviderApi()` stands in for SendGrid, Beehiiv, the parent's newsletter sources and GitHub, and keeps every call.
  - `runNewsletter(api, options)` is one real run of the newsletter generator, sent when `sendAt` is given.
  - `api.githubCalls()` is what it asked of GitHub.
  - Its Beehiiv refuses a post holding a field that Beehiiv's own page does not list, so a wrong field name fails a suite.
- `test/lib/_mail-colors.js` reads the colors of a drawn mail: `colorOf($, words)` and `buttonsOf($)`.
- **The extended case of `campaigns/recurring.test.js` deletes the Beehiiv draft it made**, by the id its own run stored, and only while the post is a draft. A run cut off before that leaves the draft, which nobody gets.
- **A campaign that a suite seeds for the emulator's own jobs carries `providers: []`**, which sends it through no role, so a run never uses a brand's own key. Such a campaign ends as `failed`, with empty results.
- Extended email tests send to `_test-<purpose>@{domain}` addresses, `{domain}` the brand's own; the live campaign alone goes to `_test-campaign@example.com`. The full email reference: [email-system.md](email-system.md).

### A live campaign

- The live cases of `campaigns/send.test.js` run in the test, on the run's brand under the id `omega-live-test`. The sender, the groups and the key stay the brand's own.
  - So the campaign is named `[TEST] omega-live-test`, and its helper segment starts with `__temp_omega-live-test_`. No brand's own campaign or segment carries that mark.
- `clearLiveCampaigns()` ([test/lib/_live-campaign.js](../../packages/backend/test/lib/_live-campaign.js)) deletes every campaign and segment with the mark, before the send and again at the end, also when a check failed.
  - It deletes the campaigns before the segments, since SendGrid refuses to delete a segment that a campaign still uses.
  - It answers once SendGrid lists none. A call that SendGrid refuses throws and names itself, never reads as nothing left, and so does a missing `SENDGRID_API_KEY`.
- After the send the case waits until SendGrid says the campaign is `triggered`, which means it went out. Nobody is in its segment, since SendGrid never gets the made-up address as a contact.
- A run cut off halfway leaves at most that one campaign and one segment, both for the made-up address alone. The next live run deletes them.

## Rules Tests

Security-rules tests run against the **compiled artifact** the emulator booted with (`dist/firestore.rules` — the brand's `firestore.rules` plus the framework half, see [build-system.md](build-system.md)), so they exercise exactly what a consumer deploys.

They use the `rules` client (`src/test/utils/firestore-rules-client.js`). Canonical pattern: **seed as admin (bypasses rules), then test operations as different users**:

```javascript
const { describe, test, emulator, steps } = require('@omega.js/backend/test');

describe('Item rules', () => {
  const step = steps();

  test('setup-docs', step(async () => {
    const { rules, accounts } = await emulator();
    const adminDb = rules.asAccount('admin');
    await rules.expectSuccess(
      adminDb.doc('items/test-1').set({
        owner: accounts.basic.uid,
        data: { name: 'Test' },
      })
    );
  }));

  test('owner-can-read', step(async () => {
    const { rules } = await emulator();
    await rules.expectSuccess(rules.asAccount('basic').doc('items/test-1').get());
  }));

  test('other-user-cannot-read', step(async () => {
    const { rules } = await emulator();
    await rules.expectFailure(rules.asAccount('basic').doc('items/admin-owned').get());
  }));
});
```

A suite that needs a DIFFERENT ruleset (proving what a brand's own rules do to
the framework's, for instance) compiles one and loads it into its own emulator
project with `initializeTestEnvironment` — `test/lib/_environment.js` is the
shared plumbing, and `test/rules/brand-merge.test.js` the worked example.

- **Realtime Database rules** ride the same emulator through the same library, but not through the `rules` client, which is Firestore-only.
  - `test/rules/sessions.test.js` covers the one tree of omega's block, `sessions`. What the block allows: [index.md](index.md#realtime-database-rules-omegas-block).
  - It loads `templates/database.rules.json`, the very file `ensureTarget()` writes into a brand, so there is no copy to drift.
  - It opens its OWN emulator project, reads the Database emulator's port off `OMEGA_DATABASE_PORT`, and drives the tree with `context.database()`.
  - The separate project id matters: the RTDB emulator keys a namespace by project id, so sharing the fixture's would overwrite the rules the fixture booted with, and `clearDatabase()` would wipe the personas' seeded sessions.

## Test Account Isolation (CRITICAL)

**NEVER use shared accounts (`basic`, `admin`, `premium-active`, …) with the `test` provider or any operation that creates side-effect data** (orders, webhooks, subscriptions, consent revocations). The test provider auto-fires webhooks that upgrade a user's subscription asynchronously — using `basic` for a payment-intent test upgrades `basic` to a paid subscription and breaks every subsequent test that depends on `basic` being a basic user.

**Rule: any test that creates persistent side-effect data MUST use a dedicated `journey-*` account.**

```javascript
// ❌ WRONG — pollutes the shared 'basic' account
const response = await http.as('basic').post('payments/intent', { provider: 'test', ... });

// ✅ CORRECT — dedicated journey account
const response = await http.as('journey-payments-intent-discount').post('payments/intent', { provider: 'test', ... });
```

**When to create a journey account:** the test uses `provider: 'test'`, creates docs in `payments-orders` / `payments-intents` / `payments-webhooks`, modifies subscription state, sends webhooks that trigger Firestore onWrite handlers, or **writes `consent.marketing` (grant/revoke)**, e.g. marketing webhook revoke events, or `DELETE /marketing/contacts` (which mirrors `revoked` to the user doc). Revoked consent persists for the rest of the run and trips the email library's consent gate (`{ blocked: 'consent' }`) on every later `sync()`/`add()` of that account. Existing examples: `journey-webhook-revoke` (webhook revoke events), `journey-marketing-sync` (extended-mode live-provider sync + cleanup; `_test.allow_*` prefix), `journey-email-preferences` (the account-page consent toggle); the marketing ones live in `src/test/marketing-accounts.js`, which the seed joins. Framework journey accounts live in one group module per concern under `src/test/` (`signup-accounts.js`, `payment-journey-accounts.js`, `payment-validation-accounts.js`, `machinery-accounts.js`, `marketing-accounts.js`, `flows-accounts.js`): add a new one to the group its suite belongs to. A new group is a new `<group>-accounts.js` exporting one object of accounts, spread into `JOURNEY_ACCOUNTS` in `src/test/account-table.js`, whose spread order is the seed order. Consumer tests add theirs to the project's `test/_init.js` `accounts` array.

**Shared accounts are safe for:** validation-only tests (missing fields, invalid input, auth rejection, unknown provider), read-only operations, and tests with no async side effects.

**A FABRICATED payment uid needs an auth user.** A suite that invents a uid instead of using a persona — a shape no persona holds, a doc the pipeline is meant to write itself — must stand the Firebase auth user up itself first, with seeding's own `admin.auth().createUser` shape, password included ([test/routes/payments/checkout/purchaser-guard.test.js](../../packages/backend/test/routes/payments/checkout/purchaser-guard.test.js)). Both payment seams refuse a uid this project has no Firebase auth user for ([#399](https://github.com/omegajs-dev/omega/issues/399)): the checkout answers 403 and the webhook pipeline completes the event with `refusal.reason: 'user-without-auth'`, writing nothing. A seeded user doc alone is not enough.

## Test Naming Conventions

- **Test names:** kebab-case, descriptive: `'user-can-read-own-doc'`, `'duplicate-submission-rejected'`
- **File names:** match the route method or collection name: `post.js`, `submissions.js`, `signup.js`
- **Descriptions:** present tense, concise: `'Schema validation'`, `'Submission lifecycle'`

## Common Patterns

**Auth rejection** — always test that unauthenticated requests fail:

```javascript
test('unauthenticated-rejected', async () => {
  const { http } = await emulator();
  const response = await http.as('none').post('omega/user/activity', {});
  assertError(response, 401, 'Should fail without authentication');
});
```

**Duplicate rejection** — send concurrent identical requests; exactly one should win:

```javascript
test('duplicate-rejected', async () => {
  const { config } = await emulator();
  const url = `${config.apiUrl}/submissions`;
  const body = JSON.stringify({ name: 'Dupe' });
  const [a, b] = await Promise.all([
    fetch(url, { method: 'POST', body }),
    fetch(url, { method: 'POST', body }),
  ]);
  const successes = [a, b].filter(r => r.status === 'success');
  const failures = [a, b].filter(r => r.status === 'fail');
  assert.ok(successes.length === 1 && failures.length === 1, 'One should succeed, one should fail');
});
```

**Cleanup:** an `after` hook in the file deletes what its cases created (see [Test Data Cleanup](#test-data-cleanup--at-the-start-of-every-run) for the start-of-run wipe):

```javascript
after(async () => {
  const { firestore } = await emulator();
  try {
    await firestore.delete(`submissions/${id}`);
    await firestore.delete(`forms/${formId}`);
  } catch (e) { /* ignore cleanup errors */ }
});
```

## Key Test Files

| File | Purpose |
|------|---------|
| `src/cli/commands/test.js` | The verb: refusals, the target checks, then `runScopes` with the stack as its once-per-run work |
| `src/cli/commands/test-stack.js` | The verb's stack: staging, the config, an opened lane, boot or adopt |
| `src/cli/commands/test-seed.js` | The verb's seed: the stack checked and seeded once, each chosen scope's `test/_init.js` setup |
| `src/cli/commands/test-self.js` | The package's own run: the sandbox target or the bundled fixture project, wired up to boot |
| `src/utils/package-root.js` | `PACKAGE_ROOT`: the package root, the framework scope's folder; `PACKAGE_JSON`: its manifest; `TEMPLATES_DIR`: its shipped `templates/` |
| `src/cli/utils/test-run.js` | The once-per-run pre-flight in the verb's process: the env, the checks, the seed, the `test/_init.js` setups |
| `src/cli/utils/emulator-adoption.js` | Adopt the running emulator, or boot this project's own |
| `src/cli/utils/emulator-hosts.js` | `EMULATED_SERVICES`: the data services every boot starts; `emulatorHostsEnv()`: the host var of each, from the resolved ports |
| `src/cli/utils/stack-env.js` | `stackEnv()`: what a boot hands its firebase child, those addresses and a temp folder of its own |
| `src/cli/utils/stack-processes.js` | `endStack()`: ends what carries that folder in its environment, the teardown's proof that a process is this stack's; only pids leave the file |
| `src/test/emulator-admin.js` | The [seed guard](#the-seed-guard): `emulatorAdmin()` makes the emulator's firebase-admin app, `assertEmulator()` refuses any other client |
| `src/test/emulator-database.js` | `emulatorDatabaseUrl()`: the Realtime Database emulator's URL for a project, as the Functions runtime gets it |
| `src/test/index.mjs` | The test door, `@omega.js/backend/test` |
| `src/test/emulator.js` | `emulator()`: a suite's helpers, built once per file |
| devkit's [`src/test/run-facts.js`](../../packages/devkit/src/test/run-facts.js) | The run's facts file (`OMEGA_TEST_RUN`), written by the verb, read by `emulator()` |
| `src/test/record-check.js` | [The check of the documents](#the-check-of-the-documents): `checkRecords({ admin, records })` answers a line for each fault. `records` is the resolved config's, omega's own exceptions among them |
| `src/test/runner-host.js` | firebase-admin and the instance booted as a runner host |
| devkit's [`src/test/connect-trap.js`](../../packages/devkit/src/test/connect-trap.js) | The connect trap |
| `src/utils/test-lanes.js` | `declaredLanes()`: the opt-in lane list |
| `test/` | @omega.js/backend core tests |
| `src/test/utils/http-client.js` | HTTP client |
| `src/test/utils/firestore-rules-client.js` | Rules testing client (`asAccount` / `expectSuccess` / `expectFailure`) |
| `src/test/utils/email-capture.js` | Testing-mode email capture (`readCaptured` / `clearCaptured`) |
| `src/test/test-accounts.js` | The test-account door: re-exports the personas, the seed table and the seed's steps from the modules below |
| `src/test/account-table.js` | The seed table: the persona groups joined in seed order, the Google picker personas, `getAccountDefinitions()` |
| `src/test/<group>-accounts.js` | The persona groups: `static-accounts.js` (with `lane-accounts.js`) and the six journey groups `account-table.js` joins |
| `src/test/persona-*.js` | What each persona is derived from: profile, subscription, usage, referrals, dates; every date is `stamp()` of `@omega.js/client/modules/stamp.js`, so its two halves name one whole second |
| `src/test/account-create.js` | Creating the personas on the emulator, `TEST_ACCOUNT_PASSWORD`, `SEED_CONCURRENCY` |
| `src/test/account-wipe.js` | The pre-test wipe: `flushEmulatorFirestore()`, `deleteTestUsers()` |
| `src/test/order-fixtures.js` | A persona's `payments-orders` record: `buildOrderFixture()`, `seedOrderFixture()` |
| `src/test/session-fixtures.js` | A persona's active sessions in the Realtime Database: `buildSessionFixtures()`, `seedSessionFixture()` |
| `test/routes/test/schema.test.js` | Schema-validation reference test |
| `test/routes/user/activity/flow.test.js` | Full-lifecycle route suite reference |
| `test/rules/user.test.js` | Rules-test reference |
