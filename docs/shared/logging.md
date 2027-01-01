# Logging — the tag contract and the file contract

Two contracts live here. **What a line says**: every log line carries one identity tag.
**Where a line lands**: every dev server, build, test runner, emulator and watcher tees
its whole run to a greppable file ([#197](https://github.com/omegajs-dev/omega/issues/197)).
The tag contract first, the file contract from [The file tee](#the-file-tee) down.

## The tag contract

Every log line in the ecosystem carries ONE identity tag: `[@omega.js/<package>:<module>]`.
The module segment is the file's identity (`push`, `watcher`, `auth:sync` — sub-modules
join with `:`). Ratified 2026-07-29 ([#12](https://github.com/omegajs-dev/omega/issues/12)).

### The debug level (`OMEGA_DEBUG`)

`debug` is the ONE opt-in level ([#230](https://github.com/omegajs-dev/omega/issues/230)): a
backend `ctx.debug(...)` line is dropped whole — console AND the log file — unless
`OMEGA_DEBUG` is set (truthy STRING semantics, the house's `TEST_EXTENDED_MODE` idiom:
`OMEGA_DEBUG=0` reads as on; read live per line). Fat payloads belong there: full user
records, raw webhook bodies. The build-time devkit logger's `logger.debug(...)` reads the same
switch the same way. Two related quieting rules from the same issue: boot-time
environment notes (the TEST banner, the resolved-mode line) are suppressed under the
emulator (`FUNCTIONS_EMULATOR`) and latched once-per-process everywhere else, and the
`omega dev` leg output collapses consecutive duplicate lines into one plus a
`(repeated N×)` note.

### PII and secrets

- **A normal line names a person by user id, on every target.** It holds no email address, name, postal address, phone number or picture. A backend line stays in Google's logs for weeks, and everybody who may read a brand's logs can read it. A desktop app's `runtime.log` is the file a customer sends in.
  - A person with no account is not named: a contact of a mailing list has the id of its request alone. A webhook's line gives the event's id beside the user's.
  - The address goes in a `debug` line beside the normal one, which is written only while `OMEGA_DEBUG` is on.
- **A line never prints a document whole.** A user document carries `api.privateKey`, the consent records and the sign-up's IP, so one `JSON.stringify(user)` stores a live credential in plain text ([#632](https://github.com/omegajs-dev/omega/issues/632)).
  - The rule covers every object a caller hands in: log the identifier, not the payload. A payload's shape, its field names or a count, is fair game.
  - A secret that has to be acknowledged at all renders through backend's `redactSecret()` (`***<last 4> (<n> chars)`).
  - A device is named by the last eight characters of its push token, `shownToken(token)`: whoever holds the whole one can push to it.
  - A checkout or billing portal link is never printed, in the answer's line either: whoever holds it is let in.
- **A desktop app names its private start flags.** Its log holds the arguments of each launch, with `***` for the value of a flag in `startup.privateFlags` ([desktop/logging.md](../desktop/logging.md#private-start-flags)).
- **An outside service's own words can quote an address**, so they go through backend's `redactTextForLog()`. The line of a 5xx does that by itself.
  - That holds for what it answers as well as for what it refuses: a sender list or a segment's query can hold an address.
  - A result that carries such words, as a campaign's does, goes through `redactResponseForLog()`. What is answered and stored keeps them.
- **An error is a document too.** A page prints and reports a service's refusal that can hold a person's words or address by its status or code, never as a `cause`: `wonderful-fetch` makes the message out of the service's whole answer, and Firebase can put the address and the sign-in on `customData`.
- **The lines every backend request writes** (the request, its headers, its settings, the answer) hide the person by themselves, at any depth. `***` stands for:
  - a value that is an email address, `%40` in a web address counting as `@`;
  - what stands under a key for a name, a phone number or a picture, under `personal`, or under `identity`, a connected account's profile (the list: `PERSON_KEYS` in `packages/backend/src/omega/helpers/log-redaction.js`). The same names as a parameter of a web address count too;
  - a name beside an address.
- **The brand's [edge key](../manager/edge.md#the-edge-key) is on no line**, a request's headers included. A backend whose key is not in place names `npx omega manage` in its log, once for each running copy, and only for a brand that can have a key.
- **A route whose body is somebody else's words about a person** (a service's event, a mail) says `export const privateBody = true` beside its handler. Its lines hold the body's field names and the event's id and type, never a value ([routes.md](../backend/routes.md#a-route-whose-body-is-somebody-elses-words)).
  - The answer on the wire is never changed, only the log line.
- **A route that answers a person's whole record, a stored document or a whole file passes `{ log: false }`**, so its answer has no `Sending response` line: `ctx.respond(answer, { log: false })`.
  - omega's own do it for an account, a person's sessions, a feedback, a data request, a document of either database, a vert, a campaign, and a post or a file of a website. A route of your own that answers one does the same.

**A third party's credential is a credential.** An OAuth token exchange response holds the
access, refresh and id tokens; the identity a provider answers with is the user's PII. Both
used to ride `ctx.log` on every connection link
([#641](https://github.com/omegajs-dev/omega/issues/641)) — a line names the provider,
the uid and whether the exchange succeeded, and nothing else. The same rule reaches an
HTTP helper's own switches: `wonderful-fetch`'s `log: true` prints its whole configuration,
headers included, so it never rides a request carrying ANY credential header — an
`authorization` token, or the `omega-admin-key` an internal call authenticates with
([#702](https://github.com/omegajs-dev/omega/issues/702)). Backend's
`test/security/fetch-log-secrets.test.js` scans the source and fails that pairing.

### Whose line it is

- **The backend's logger names the person by itself.** `uid=<user id>` stands in the front of a line, right after the id of the request:

```
[@omega.js/backend:omega_api] <request id> uid=<user id>[ <prefix>]: message
```

- In a request it is the caller, from the sign-in on. In an event it is the account of the record: the Auth user, else `{uid}` in the document's path, else the document's `owner`. A brand's own routes and events get it with no change.
- Work for somebody else goes on with `ctx.forUser(uid)`, and its lines name that account: a job that walks through many people, a mail, an admin who acts on a customer ([backend/index.md](../backend/index.md#context-ctx)).
- A line written before anybody is known holds the id of its request alone. So does a payment dispute's, before its charge is found.
- To read what happened to one person: [backend/cli-logs.md](../backend/cli-logs.md#following-one-person).
- **An app and the website say it once at each change of person**: `Signed in: uid=<id>`, `Signed out: uid=<id>`, or `Nobody is signed in` at a start with nobody. Every line up to the next one is that person's.
  - The line comes as the sign-in begins, before the account is read. So a read that fails is already under that person.
  - At a switch from one person to another desktop and the extension's worker print two lines, the sign-out and the sign-in. The website prints the second alone.

### The two surfaces

- **Build-time** (CLI, gulp, tests, the manager's services): the devkit logger prints a
  timestamp bracket first — `[HH:MM:SS] [@omega.js/web:watcher] message`. Construction
  stays `new Logger('watcher')`; the package segment derives at construction from the
  constructing file's nearest `package.json` (stack-based, cached, non-throwing —
  fallback `@omega.js/devkit`). Home: `packages/devkit/src/logger.js`.
- **Runtime** (browser, electron renderer/main, extension): NO timestamp, since devtools
  stamps lines. Every browser-side line comes from ONE factory, `runtimeLogger(<package>)`
  in `@omega.js/config/runtime-logger`, which answers that package's `createLogger(module)`.
  - Five packages are a short binding of it: client (`src/modules/logger.js`), analytics and monitoring (`src/logger.js`), web (`core/js/libs/logger.js`, through the client, since core js ships as source) and extension (`src/lib/logger-lite.js`).
  - A logger is `{ tag, log, info, warn, error, debug }`. Each method is a getter that hands back the bound `console` method, so devtools names the file that logged. Nothing can assign one: a test that captures lines swaps the `console` method.
  - Desktop's `src/lib/logger-lite.js` is its own: it also writes `runtime.log` and carries a window's lines to the main process.
- **Backend** (Cloud Functions) is server-side runtime: in PRODUCTION Cloud Logging
  stamps every entry, so every level emits the tag ALONE —
  `[@omega.js/backend:<module>] <request id>[ uid=<id>][ <logPrefix>]: message`. Outside
  production (the emulator's `>` prefix carries no time; plain local runs have
  nothing at all) the same `[HH:MM:SS]` bracket the build-time logger prints opens
  the line ([#130](https://github.com/omegajs-dev/omega/issues/130)). The module
  segment is the invocation's function name, which the context already knows
  (`options.functionName || FUNCTION_TARGET`). Home:
  `packages/backend/src/omega/context/logging.js`. A shared backend module
  that logs outside a ctx carries its own file identity.

### Markers and exemptions

- **A dry run has one line, `⊘ Dry run: would <what>`**, on every command: the deploy of each
  target, `omega update`, `omega purge`, `omega onboard`, `omega i` and `omega manage`.
  Devkit's `dryRunLine(what)` (`packages/devkit/src/dry-run.js`) holds the words, and each
  command prints them through its own logger, so one search finds every plan.
- The manager's reconciliation report is product output, not logging: it stays
  untagged by design. That covers ALL its rows, the indented `✓ / ⚠ / ✗` lines and
  the `⊘ Dry run: would <what>` rows of a dry run
  ([how a step prints](../manager/index.md#how-a-step-changes-an-outside-service)).
- Backend's record classifiers (`skip`, `expire`, `authenticated`, `test-mode`, …)
  classify one function's records, not modules. They survive as leading WORDS, never
  brackets (`ctx.log('local: Clearing...')`) — a bracket there would read as a second
  identity tag ([#121](https://github.com/omegajs-dev/omega/issues/121)).
- Test harnesses and fixtures are exempt; web's `core/js/pages/test/` demo pages are
  NOT (they ship).

### Enforcement

`scripts/log-tags.test.js` (runs in root `npm test`) scans `packages/*/src` and `packages/web/core/js`
for any log call, or list of arguments built as `['[tag]', ...args]`, whose message starts with a static bracket tag that is not the full
`@omega.js/<package>:<module>` form, so an `@omega.js/` tag with no `:<module>` part fails too. It self-tests its own red path. New
code uses the surface's shared logger — never a hand-written bracket prefix.

## No tracking marks in a message, a brand file or a comment

- No message omega prints holds a mark only this repo can read, and no file it scaffolds, builds a page from or copies into a brand does, comments included. A mark is:
  - an issue number, or a link to one of this repo's issues;
  - a tag of the old plan board, or a step of a plan (a round, a phase, a wave);
  - the owner's name, or a date right after "reimagined", "composition", "since", "ruled", "ratified" or "narrowed"; in a comment, any date but a value (quoted, or in a path);
  - a section of the sections spec by its number alone; a section after `RFC <number>` names its standard and passes.
- The sentence stays whole without the mark. Where a reader needs more, name the doc page: `docs/web/omega-sections-spec.md § 8`.
- Every comment of ours, in source a brand never receives too, is held to these marks and to the rest of the comment rule: [CONTRIBUTING.md § Code comments](../../CONTRIBUTING.md#code-comments).
- `scripts/tracking-marks.test.js` holds it: it reads shipped source's strings through a parser, each written file whole, and every tracked file's comments by kind.
- `scripts/tracking-marks.js` says what a mark looks like: `#` with two to four digits is one, a gray (`#333`), an order number and a page anchor are none.

## No real mail address in a file that ships

- **No file that ships holds a mail address at a host somebody could own.** An address omega needs comes from the brand's config, and a sample is at `example.com`.
- `scripts/tracking-marks.test.js` holds it too: it reads each of those files whole, comments included, and names each address with its file and line. `realAddressesIn()` in `scripts/tracking-marks.js` says what counts as one.
  - It reads `docs/` and each package's README too.
- These pass:
  - a host nobody can own: `example.com`, `example.org`, `example.net`, `.example`, `.test`, `.invalid`, `.localhost` and `.local`;
  - Google's robot accounts, GitHub's no-reply addresses, git's sign-in name (`git@`), the key in an error report's address and a picture's `@2x`.
- A file whose sample needs a real host stands in `SAMPLE_HOSTS` of that suite, with its reason. One that no longer holds such an address fails the suite until it is taken off.
- The check reads whole addresses only. One whose name is filled in by code, such as `${uid}@host`, is not seen.

## The file tee

Nothing an OMEGA surface prints is terminal-only. ONE abstraction does it —
`packages/devkit/src/attach-log-file.js`, vendored into every framework — and every
surface attaches it at its entry point.

- **Both sinks, always.** A chunk reaches the terminal exactly as written (colors
  intact) and the file with ANSI escapes stripped, so `grep` and `tail -f` read clean.
- **Synchronous fd writes.** A stream's buffer dies with the process, dropping exactly
  the lines that describe a crash. The per-write syscall buys the crash tail.
- **Truncate on attach.** A new launch clears the previous run's log — no history, no
  rotation (the ruled retention, see below).
- **Stackable.** `createTee()` returns an independent tee; an attach captures the
  CURRENT writers, so tees nest and each detach restores exactly what it found (LIFO).
  The default export is the process-wide singleton, which is what a CLI verb wants; two
  attaches of different paths on the singleton stack the same way (a verb run inside
  another verb's process), and its `detach()` pops the newest. A verb detaches through
  the handle its own attach returned; a test harness that runs a verb takes
  `attachLogFile.mark()` first and calls the restore it returns after, which takes off
  exactly the layers the run pushed (one, several, or none), never a blind `detach()`.
- **`createChildLog()` for spawned children.** A child's stdout/stderr never pass
  through this process' writers; the caller mirrors each buffer to the terminal —
  which the verb's own tee then catches, making the verb log a SUPERSET of the child
  file — and hands it to a child log, which adds the one thing the tee has no use for — a
  mid-run `roll()`, requested by touching a reset sentinel, so a days-long emulator
  log can be freshened without restarting it.
- **CI is a no-op.** Under `CI=true` / `GITHUB_ACTIONS=true` the tee declines: the
  runner captures its own output and no `logs/` is left in the workspace.
- **A log it cannot open is a lost log, never a lost process.** The tee warns once and
  the run continues untouched.

## Where every log lives

`<targetRoot>` is a target dir in a brand (`targets/web`, `targets/backend`, …);
`<brandRoot>` is the brand monorepo root.

| Surface | File | What's in it |
|---|---|---|
| **Per target** — every framework, same three names | | |
| `omega dev` (web) · `omega serve` / `omega emulator` (backend) · `npm start` (desktop, extension) | `<targetRoot>/logs/dev.log` | the whole dev run: boot, ports, watcher rebuilds, the crash — plus every child chunk the verb mirrored (see below) |
| `omega build` (web, backend) · production gulp build (desktop, extension) | `<targetRoot>/logs/build.log` | the whole production build |
| `omega test` | `<targetRoot>/logs/test.log` | the verb's own lines, harness boot lines, and the kit's runner's whole output for every chosen scope (it writes no log of its own) |
| `omega deploy` (web, backend, extension, desktop) | `<targetRoot>/logs/deploy.log` | the whole deploy: the scaffold, the precheck and its refusals, the dispatch, then the followed run's job logs and its verdict ([#873](https://github.com/omegajs-dev/omega/issues/873)) |
| **Backend children** — firebase's own processes. The verb mirrors every child chunk to its own terminal, so the `logs/<verb>.log` above is a SUPERSET of these; a child file is the child-ONLY view (and the one that `roll()`s mid-run) | | |
| the firebase emulator child | `<targetRoot>/dist/emulator.log` | emulator traffic: function invocations, Firestore/auth calls |
| the `firebase serve` child | `<targetRoot>/dist/dev.log` | serve output; rolls on each reload |
| `omega deploy --direct` (the firebase child) | `<targetRoot>/dist/deploy.log` | the `firebase deploy` transcript (the verb's own record is `logs/deploy.log`, one row up) |
| `omega logs` | `<targetRoot>/dist/production.log` | the Cloud Logging tail |
| firebase-tools itself | `<targetRoot>/logs/firebase-debug.log` | its own debug log, for every firebase a backend verb starts ([more](../backend/logging.md#the-debug-logs-of-firebase-tools)). It takes the file away when all went well |
| the emulators of firebase-tools | `<targetRoot>/*-debug.log` | `firestore-debug.log`, `database-debug.log`, `pubsub-debug.log`, `ui-debug.log`: theirs, never swept by us |
| **Desktop extras** | | |
| the running app itself (main + preload + renderer converge) | `<targetRoot>/logs/runtime.log` (dev) · the OS log dir (packaged) | lifecycle, window and updater lines; with the single-instance lock on (the default) emptied of earlier launches' lines by the launch that holds the lock (a duplicate launch leaves it alone), appended by every launch with each line tagged `[pid <n>]` when `protocol.singleInstance: false`, rotating at 10 MB: `docs/desktop/logging.md` |
| `npx omega logs [runtime\|dev\|build\|test]` (desktop's own verb — read, not write) | tails whichever of the four `<targetRoot>/logs/` files was named, `runtime` by default | the print/follow/open surface for all of the above; backend's `omega logs` is a different verb (the Cloud Logging tail, one row up) |
| **The read verb gap** | | only desktop and backend own a `logs` verb (devkit's `verbs.js` row); web and extension write the same `logs/{dev,build,test}.log` files and have none, so read those with `cat` / `grep` |
| `omega release` (the same dispatch `omega deploy` delegates to) | `<targetRoot>/logs/deploy.log` | the GH Actions release run, streamed locally: one name for every target's deploy ([#873](https://github.com/omegajs-dev/omega/issues/873)), where this was `logs/ci.log` |
| Windows code-signing | `<targetRoot>/logs/signing.log` | JSONL signing events (local fallback; on CI it lands in the runner home) |
| **Brand root**: each verb below tees to its OWN `logs/<verb>.log` ([#623](https://github.com/omegajs-dev/omega/issues/623)), so none truncates another's record. A FAN-OUT log holds the walk's own verdict — its header, its loud skips, its summary — because `runCommand` spawns each target with stdio inherit, so a target's output goes past the tee into that target's own log above | | |
| `omega manage` (the service walk) | `<brandRoot>/logs/manage.log` | the whole service walk |
| `omega dev` (the fan-out) | `<brandRoot>/logs/dev.log` | the boot walk, then every dev leg's prefixed output (consecutive duplicate lines collapse to one `  (repeated N×)` note) |
| `omega build` / `omega clean` (the fan-outs) | `<brandRoot>/logs/build.log` · `<brandRoot>/logs/clean.log` | the walk order, every loud skip, the per-target summary. The build's is also the proof that [the check after a commit of omega](local-dev.md#the-build-of-each-brand) reads (`scripts/brand-build.js`) |
| `omega deploy` (the fan-out) | `<brandRoot>/logs/deploy.log` | the delivery lane, then which target published in which order and the summary. Every target additionally keeps its own `<targetRoot>/logs/deploy.log` ([#873](https://github.com/omegajs-dev/omega/issues/873)), and the backend its firebase transcript `targets/backend/dist/deploy.log` |
| `omega update` (the fan-out) | `<brandRoot>/logs/update.log` | which target was checked and what it reported/installed |
| `omega test` (the fan-out) | `<brandRoot>/logs/test.log` | which target ran which scope, the brand's own `test/e2e` suites (their runner's output passes through this process, so every case's line lands here), and the aggregate verdict |
| `omega pipeline` (the live full-cycle test) | `<brandRoot>/logs/pipeline.log` | the child invocation, the deploy/verify legs, the scorecard and the PASS/FAIL verdict |
| `omega snapshot` (typed, or started by the pre-push hook) | `<brandRoot>/logs/snapshot.log` | what was packed, where it was sent, and why it was not: a program that pushes for you may show nothing its hook prints |
| `omega shrink` (typed, or started by the pre-commit hook) | `<brandRoot>/logs/shrink.log` | each photo made light with the command that brings the first one back, and why a commit was stopped |
| `omega bump`, `company`, `devlog`, `install`, `migrate`, `onboard`, `status`, and a verb passed through to the targets, such as `translate` | none here | they print to the terminal alone, and a target's own verb may keep its log there |
| the brand's cross-stack e2e (`@omega.js/devkit/test/e2e-harness`) | `<brandRoot>/test/e2e/.logs/` | `emulator.log`, `dev.log`, `page.log`; the cases' verdicts are in `logs/test.log` (above) |
| **This monorepo** | | |
| root `npm test` (`workkit test --pool=1`) | the terminal; the kit's script shell saves the whole run to `.workkit/logs/suite.log` | the root's own suites under `scripts/` and `test/e2e/`, then each workspace package's block under `▶ <name>: npm test`, one row per package and the totals line |
| a narrowed run (`npm test -- <file>` at the root, `npm test -- <files>` in a package) | the terminal; the kit's script shell saves an `npm test` to `.workkit/logs/test-run.log.<start>-<pid>` | one line per case and the totals line; the runner itself writes no log file |
| `npm start` (the watcher) | `.temp/logs/watch-all.log` | is it alive, did it respawn, what did it rebuild |
| every e2e lane's environment | `.temp/<lane>/` | `emulator.log`, `page.log`, `sw.log`, `screenshots/`, the journey's numbered stage logs |

The e2e lane dirs are `.temp/flows-e2e/`, `.temp/auth-token-e2e/`, `.temp/verts-e2e/`,
`.temp/desktop-auth-e2e/`, `.temp/extension-auth-e2e/`, `.temp/plugin-lane-e2e/`, and `.temp/journey/`.
None holds a verdict: a failed case is a `✗` line in the run's log, so one grep finds every
failure:

```bash
grep '✗' .workkit/logs/suite.log brands/*/logs/test.log
```

### Retention (ruled 2026-08-05)

**Clear on launch, sweep what is stale.** Every other log truncates when its surface
starts and never rotates, and no history is kept: the question a log answers is "what
did the run that just happened do?". The one exception is desktop's `runtime.log`: it
rotates at 10 MB in both lock modes, and with the single-instance lock off launches
also append and tag each line `[pid <n>]` (the desktop row of the table above). The backend additionally sweeps its own stale `dist/*.log`
files and reset sentinels at every verb start, and deliberately leaves the debug logs of
firebase-tools alone, in `logs/` and at the root (a crashed run is diagnosed from them). `logs/` is gitignored
everywhere, scaffolded brands included.

### Grep the logs — do not re-run the process

The whole point of the tee is that the answer is already on disk. A running dev server,
emulator or watcher belongs to the user: never restart one, and never re-run a suite,
just to see output.

```bash
tail -50 targets/web/logs/dev.log                # is the dev server up, what did it last build
grep -i error targets/backend/dist/emulator.log  # what the emulator actually served
grep '✗' .workkit/logs/suite.log              # which case of the last root run broke
tail -100 .workkit/logs/suite.log             # what the last root run printed
```
