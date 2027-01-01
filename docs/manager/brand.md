# Working in a consumer brand monorepo

> Framework-owned. This is the brand-root guide: what a session inside ANY consumer brand needs before touching files. Brands reach it through the agent-docs chain (their root `AGENTS.md` imports the manager's `AGENTS.md`, which imports the omega map; contract: [../shared/agent-docs.md](../shared/agent-docs.md)) and through the omega plugin's `omega:manager` skill. Brand-specific notes never go here; they live under the Custom marker of that brand's own `AGENTS.md`.

## What you are working in

A **brand monorepo**: one brand (`config/omega.json5`), npm workspaces, one dir per enabled target under `targets/`. The `@omega.js/*` frameworks do the heavy lifting — targets stay thin (config + content + custom routes/pages).

**Every `targets` key is a target NAME, and every entry declares its `type`** ([#886](https://github.com/omegajs-dev/omega/issues/886)). The name is the whole address: the folder `targets/<name>`, the `--target=<name>` word, and the derived-repo suffix; the type says WHICH framework runs there. A brand runs two web targets by declaring two names (`web: { type: 'web' }` beside `community: { type: 'web' }`), each in its own folder.

| Target dir | `type` | Framework | Required reading |
|---|---|---|---|
| `targets/web/` | web | `@omega.js/web` | the `omega:web` skill → `docs/web/index.md` |
| `targets/backend/` | backend | `@omega.js/backend` | the `omega:backend` skill → `docs/backend/index.md` |
| `targets/desktop/` | desktop | `@omega.js/desktop` | the `omega:desktop` skill → `docs/desktop/index.md` |
| `targets/extension/` | extension | `@omega.js/extension` | the `omega:extension` skill → `docs/extension/index.md` |
| `targets/<name>/` | custom ([#603](https://github.com/omegajs-dev/omega/issues/603)) | none — the target's own stack | its own README; the contract is [index.md](index.md) § Custom targets |

The table's names are the CONVENTION (a target named for its own type), not a rule: a name is any dir-safe slug, and a target whose name is not its type serves `https://<name>.<brand host>` by default. A missing or unknown `type` is a validation error naming the key; an array value is one too, since a second target of a type is a sibling KEY, never an instance ([../shared/breaking-changes.md](../shared/breaking-changes.md)).

**Before doing ANY work inside a target, read its framework's guide** — the omega plugin's inject hook loads the matching skill automatically in that target, and the skill points at the guide; architecture, conventions, APIs, and gotchas live there, not here.

A **custom target** is the exception: `targets.<name>: { type: 'custom' }` in the brand config declares a target no framework owns (a Render API, a worker, a script). It has no framework guide and no framework services — everything it can do is what its own `package.json` scripts (`start`, `build`, `test`, `deploy`, `clean`) declare, and the manager runs those.

## Brand root anatomy

- `config/omega.json5`: THE brand config (shared sections + `targets.<name>`, each entry declaring its `type`; key presence = target enabled). Targets in a brand carry NO config file of their own.
- `config/omega.<environment>.json5`: the OPTIONAL per-environment overlay of that config ([#856](https://github.com/omegajs-dev/omega/issues/856)), the config twin of the `.env.<environment>` files below. Overrides ONLY, never a second copy of the config: the run's own environment picks exactly one file, its values win over `config/omega.json5`, and every other environment's file is never read. Put a `pk_test_…` publishable key in `config/omega.development.json5` and keep the live key in the base. Nothing scaffolds these, and a brand needs none; write one the day a PUBLIC value differs by environment (secrets stay in `.env`). Committed like the config beside it. The mechanics: [../shared/config.md](../shared/config.md#resolution).
- `.env`: secrets, ALWAYS (the config loader hard-fails secret-shaped keys in omega.json5). Gitignored. Its `Default Values` section is the framework's (every known key's group, comment and `# KEY=""` placeholder, rewritten by every manage with your values kept on their lines); a key of your own goes under `Custom Values`, which is never touched. The company `.env` has the same two sections.
- `.env.development` / `.env.testing` / `.env.production` — the per-environment OVERLAYS of that `.env` ([#586](https://github.com/omegajs-dev/omega/issues/586)). Only the keys that differ for one environment: the run's own environment picks exactly one file, its values win over the base, and every other environment's file is never read. Put a `sk_test_…` in `.env.development` and the live key in `.env`. Onboard scaffolds all three empty; `.env.*` is gitignored. The mechanics: [../shared/config.md](../shared/config.md#the-env-cascade-secrets--d15).
- `.omega/` — the secrets store, run output, caches, and the per-machine deploy record. Gitignored; never commit it. No durable state file: every provisioned fact the manage cycle resolves lands in `config/omega.json5`, every secret in `.env` ([#434](https://github.com/omegajs-dev/omega/issues/434)).
- `targets/<target>/` — one workspace per enabled target (see table above). A brand still carrying the old `apps/` folder renames it by hand, once, from its note in the register ([../shared/breaking-changes.md](../shared/breaking-changes.md#2026-12-17-omega-stops-converting-old-brand-folders-and-files-1383)): no verb heals it or names it.
- `workers/`: the brand's own Cloudflare Worker scripts, deployed by the edge service's `workers` operation (a `script` name resolves here first, then in the [company](company.md) tree's `workers/`, then in the framework's own set). Committed beside `config/` and `targets/`; nothing scaffolds it ([edge.md](edge.md)).
- `themes/<id>/`: a website theme every website of the brand can name. A target's own `src/themes/<id>/` wins over it, and it wins over the [company](company.md) tree's and the packaged one, each folder whole ([../shared/theming.md](../shared/theming.md)).
- `logs/`: the brand-level run logs, one file for each verb that keeps one: `logs/manage.log`, `logs/dev.log`, `logs/build.log`, `logs/clean.log`, `logs/deploy.log`, `logs/update.log`, `logs/test.log`, `logs/pipeline.log`, `logs/snapshot.log`, `logs/shrink.log` ([#623](https://github.com/omegajs-dev/omega/issues/623)). Gitignored, truncated on every launch.
- `docs/next-deploy.md`: the steps that a change of omega asks for at the next deploy, each with the date and the title of its [note](../shared/breaking-changes.md). It is there only while a step is open. Whoever deploys works it off and deletes it.
- `AGENTS.md`: the doc chain. Its `Default Values` section imports the framework guide and is rewritten by every manage; everything under `Custom Values` is the brand's own ([../shared/agent-docs.md](../shared/agent-docs.md)).
- `.nvmrc` and the root `package.json`'s `devEngines`: the one Node version everything in the brand runs on, written by every manage from the config's `node.toolchain` ([../shared/config.md](../shared/config.md#the-node-versions-node)). npm refuses any other version.
- `.gitignore`: the same two sections. `Default Values` is the framework's ignore list (dependencies, build output, `.omega/`, `logs/` and the cross-stack e2e's `test/e2e/.logs/`, `.env` and `.env.*`, OS files), rewritten by every manage so a line the framework retires leaves; an ignore of your own goes under `Custom Values`, which is never touched. The company tree's `.gitignore` works the same way.
- `.gitattributes`: the same two sections. `Default Values` marks the files that are content and not code (posts, pictures, saved translations and the like), which [need no test](../shared/testing.md#what-needs-no-test-in-a-brand). A mark of your own goes under `Custom Values`. Onboard writes the file and every manage heals it. Commit it.

**The brand's repos are named `<brand.id>-<role>`** (Ian 2026-09-07, [#809](https://github.com/omegajs-dev/omega/issues/809)). Three roles exist today: `omega`, the brand's SOURCE monorepo (the one you are working in); `releases`, the one public repo the desktop releases and the autoupdater feed live in; and one per GitHub-hosted web target, `<brand.id>-<target name>`, holding that target's BUILT site ([#883](https://github.com/omegajs-dev/omega/issues/883)). All three are derived, never typed: `@omega.js/config` answers `sourceRepo`, `releasesRepo` and `websiteRepo(name)` under the owner `repo.owner` names, so every verb that addresses a repo (`omega deploy --direct`, the manager's repo service, desktop's release lane) reaches the same address. A clone whose `origin` names another repo than `<brand.id>-omega` under `repo.owner` (a transfer or a rename the config never heard of) makes `omega manage` and `omega deploy` refuse, naming both slugs, until one of the two is fixed ([#934](https://github.com/omegajs-dev/omega/issues/934), [repo.md](repo.md)). No repo NAME is configurable anywhere: a repo name that must differ is a brand id that must differ. The whole declaration is `repo: { provider: 'github', owner }` in `config/omega.json5`; onboarding writes `repo.owner` from its owner question, `--owner=<owner>`, or the clone's origin remote ([index.md](index.md#onboarding)). A company that names the owner answers for its brands, with [two exceptions](../../packages/manager/README.md#what-a-new-brand-takes-from-its-company). The brand root `package.json`'s `private` field (absent = private) is the one statement of the source repo's visibility. Its `license` field is `UNLICENSED` by default (closed-source commercial), the value the Firefox listing reads on a first publish ([#884](https://github.com/omegajs-dev/omega/issues/884)); a brand that ships open source sets an SPDX id there.

### The placement contract — where a thing lives, and what refreshes it

**Authored-once shared things live at the brand ROOT and are distributed from there** (`config/omega.json5`, the `.env` files, the agent docs); **target code and every generated artifact live IN the target** (build hooks, logs, `dist/`, the composed per-target env). A file that is not authored is DERIVED: it refreshes on the verb that owns it and is never hand-edited ([#623](https://github.com/omegajs-dev/omega/issues/623)).

The asymmetry the contract had to settle: `config/omega.json5` is **walked**, never copied — a key deleted at the root is gone from the next read everywhere. `.env` is walked too since [#678](https://github.com/omegajs-dev/omega/issues/678) retired dispersal, so the ONE env copy left is the backend's `dist/.env`, recomposed by every verb that stages it. Neither surface can leave a deleted key behind.

One row per surface; **Siblings** is the set that must match each other (a new mechanism on one sibling and not the others is a defect):

| Surface | Authored where | Lands where | Mechanism | Siblings |
|---|---|---|---|---|
| Brand config | `<brandRoot>/config/omega.json5` | read in place, no copy | **walked** (`defaults ← company ← brand shared ← brand targets.<name> ← local`) | every target reads the one file through `@omega.js/config` |
| Env + secrets | `<brandRoot>/.env`, `.env.<environment>`, company `.env` under both; `.omega/secrets/` for provisioned key material; `targets/<target>/.env` is an optional per-key override | the run's own process env; backend also `targets/backend/dist/.env` | **walked** per verb; the backend `dist/.env` is **generated** per verb ([#678](https://github.com/omegajs-dev/omega/issues/678)) | web · backend · desktop · extension compose from the same cascade (the runtime `environment()` accessor is the open parity gap: [#717](https://github.com/omegajs-dev/omega/issues/717)) |
| Owner hooks | `<brandRoot>/config/hooks/<point>.js`, else the company tree's | loaded in place, no copy | **walked** at the call site | every hook point the services declare (today `account/password.js`); committed by default |
| Target build hooks | `targets/<target>/hooks/<point>/{pre,post}.js` | in the target | **scaffolded once** (copy-once), then the target's own file | desktop · extension: one ctx (`{ build, projectRoot, mode }`, `build` the framework's plain build module), same per-target discovery, desktop adds release/notarize; web has NONE by design and backend's "hooks" are Firebase blocking functions, a name collision ([#591](https://github.com/omegajs-dev/omega/issues/591)) |
| Logs | nobody: output only | `<brandRoot>/logs/<verb>.log` · `targets/<target>/logs/{dev,build,test}.log` | **generated**, truncated per launch, gitignored | every brand-root verb (manage, dev, build, clean, deploy, update, test, pipeline, snapshot) · every target |
| Translations | source strings in the target's own content | `targets/<target>/translations/{lang}/{namespace}.json` | **generated incrementally, COMMITTED** — a warm cache builds with no AI credentials ([#24](https://github.com/omegajs-dev/omega/issues/24)) | web today; any future target that renders copy |
| Caches | nobody — derived data | `<brandRoot>/.omega/cache/**` | **generated**, gitignored, safe to delete (`--force` ignores them) | every caching service: edge reads, the update fingerprints, web's firebase-auth helpers |
| Build output | nobody — compiled | `targets/<target>/dist/` (+ `packaged/`) | **generated** per verb, gitignored, never edited | every target |
| Agent docs | the framework monorepo's `docs/`, shipped inside `@omega.js/manager`; the brand's own notes under the Custom marker of `<brandRoot>/AGENTS.md` | `<brandRoot>/AGENTS.md`; `.claude/settings.json` | **distributed**: the import reaches the map through the installed manager, and a locally linked manager's docs are synced before nearly every omega verb ([../shared/agent-docs.md](../shared/agent-docs.md)) | every brand root; targets carry none by design |
| Package scripts | the manifest's other keys are yours | `<brandRoot>/package.json` + each `targets/<target>/package.json` | **generated write-on-change**: only the named verb keys, every other key and the ordering untouched | brand root (`start`, `manage`, `deploy`) · every target's framework scripts: one `"<verb>": "omega <verb>"` per fan-out verb its framework owns (derived from the verb table), `start` (`omega dev`, derived from the `dev` row), plus the framework's declared `projectScripts` (desktop's and extension's `gulp` and the rest the table cannot derive) |
| Tests | per surface: `targets/<target>/test/`; the brand's own browser lane, the suite files under `<brandRoot>/test/e2e/` | in place | **walked**: the brand lane, then each target's own runner, fanned out by the brand-root `omega test` ([#775](https://github.com/omegajs-dev/omega/issues/775)) | every target · the brand e2e lane |

Everything inside `.omega/` is derived data. A brand's membership in a **company** is not a file there: it is one config key, `company: { id: '<parent brand.id>' }` ([#677](https://github.com/omegajs-dev/omega/issues/677)), and the company's config layer, its `.env` (under this brand's own), its hooks, themes, logos, [backend code](company.md#backend-code) and shared Apple signing files all resolve from the `company/` folder inside the company brand's own repo. Nothing else about the brand changes. The whole contract: [company.md](company.md).

## Verbs (the whole interface)

**A verb runs wherever one of its owners is** ([#985](https://github.com/omegajs-dev/omega/issues/985)). At the brand root `--target=<name>` picks the targets a verb reaches, and every fan-out runs each picked target's own `npm run <verb>`, framework and custom target alike; only a framework's own `omega <verb>` script hears the brand's args after `--`, and a brand-owned script runs bare, but for `test`, where it hears the paths and the `--filter`. Inside `targets/<name>/`, in any folder of it, a verb that target's framework owns runs on that target, exactly as the fan-out runs it there (`npm test`, `npm start`, `npx omega build`). A brand-wide verb, one only the manager owns (`install`, `manage`, `snapshot` and the like), refuses there, runs nothing, and prints the one command that does (`cd <brandRoot> && npx omega <verb> [args]`); so does any verb the target's framework does not own, with its `--target=<name>` picker, and any verb typed in a brand folder that is no framework target. A verb that needs no brand and that only the manager owns (`status`, `onboard`) is the exception: it runs the manager wherever it is typed, inside a target included.

```bash
npm start                           # local dev stack (website + backend by default; `npm run dev` is the same)
npm run manage                      # manage: reconcile EVERY service to omega.json5 (idempotent)
npm run manage -- --service=<name>  # reconcile one service (workspace, repo, cloud, edge, …)
npm run deploy                      # DELIBERATE publish fan-out: every target scaffolded, then each target's own deploy, backend first
npx omega build                     # build fan-out: every target, backend first
npx omega clean                     # clean fan-out: wipe every target's build output
npx omega test                      # test fan-out: the brand's own e2e lane, then every target
npx omega bump                      # print the brand's version; `patch|minor|major` moves the root and EVERY target
npx omega status                    # what this folder is, the push keys it has, what it lacks, and the next command (--json for scripts); writes nothing, runs anywhere
npx omega i local                   # link the local framework monorepo, brand-wide (ONE-TIME: the link is durable; rerun only to heal)
npx omega i live                    # restore published registry versions, brand-wide
npx omega translate --target=web    # any framework verb, on the targets --target= picks
```

**Any framework verb runs here too.** A verb the manager keeps no command of its own for passes through, by its row in the verb table. A fan-out verb (Runs on "every ... target" below) runs each target's own `npm run <verb>` (every spelling runs the verb's own name), custom targets included, in the fan-out order (backend first), with every arg after the verb forwarded after `--` as typed (scope words included) to a framework's own script, while a brand-owned one runs bare. A single-target command (Runs on "one target") runs the picked target's framework CLI in the target dir with the args as typed, its aliases included (`firestore:set`, `emulators`, `open`), a file path among them re-spelled from that dir and each path it prints spelled from the brand root, never through a script, and on a custom target it steps aside in one line. A fan-out verb with no `--target=` runs on every target that owns it and every custom target (which runs its script or steps aside); a single-target verb needs exactly one `--target=` and otherwise refuses, naming the targets that own it; a picked framework target that does not own the verb is refused by name, and nothing runs. `omega i local` / `omega i live` are the manager's own: one call flips the whole brand tree ([local-dev.md](../shared/local-dev.md)). Outside this table, `onboard`, `status`, `help` and `version` run anywhere, `cwd` and `logs` take one `--target=` here, and the signing box's `runner` and `sign-windows` run from any directory.

The table is every verb a brand root runs, one row per verb of the ONE verb table (`@omega.js/devkit`'s `src/verbs.js`, [devkit/index.md](../devkit/index.md)); a test holds the two in parity.

| Verb | Owner | Runs on | What it does |
|---|---|---|---|
| `dev` | manager, every framework | the brand root; one target in place | Boot the local stack (`npm start`): every selected target's own `start` script (`omega dev`, that framework's dev loop), web + backend by default, `--target=` / `--all` pick the legs, `--local` links the brand from the monorepo first, and every other flag rides each leg's `start` after `--` (`omega dev --target=web --port=3001 --no-https`). Inside a target, `npm start` runs that target's dev loop alone |
| `manage` | manager | the brand root | Reconcile every service to `config/omega.json5` (`npm run manage`) |
| `install` | manager | the brand root | `omega i local` links every `@omega.js/*` dep from the local monorepo, `omega i live` restores registry versions; one call, brand-wide, `--dry-run` plans |
| `snapshot` | manager | the brand root | Send the packed omega of the commit checked out to `omega-checks`, where a linked brand's checks on GitHub install it from. A git hook runs it on each push, `--dry-run` plans ([deploys.md](../shared/deploys.md#the-push-checks-of-a-linked-brand)) |
| `shrink` | manager | the brand root | Make the photos of the next commit light, and refuse one with a file too large for git. A git hook runs it on each commit, `--dry-run` plans ([pictures.md](../shared/pictures.md)) |
| `bump` | manager | the brand root | Print the brand's version; `patch` / `minor` / `major` moves the root and every target, `--dry-run` plans |
| `company` | manager | the brand root | `omega company init`: create the company tree in the company brand, `--dry-run` plans |
| `devlog` | manager | the brand root | Generate a commit-digest post and publish it to the brand's website target |
| `pipeline` | manager | the brand root | The brand's live full-cycle test (manage, deploy legs, verify sweep), `--dry-run` plans all three |
| `migrate` | manager | the brand root | Report the retired config and `.env` keys, `--execute` converts them unless `--dry-run` stands beside it; then each target's leg runs (`--target=` narrows the walk); the report ends on the breaking-changes register's path; the rule: [rulings.md](../shared/rulings.md) |
| `deploy` | every framework | every target, backend first | The DELIBERATE publish (`npm run deploy`) |
| `build` | every framework | every target | Build each target in its own framework's hands |
| `clean` | every framework | every target | Wipe each target's build output |
| `update` | every framework | every target | Dependency freshness: installs the safe set and moves the whole family; `--dry-run` only reports |
| `test` | every framework | the brand's e2e lane, then every target | Each target's own suites; `--scope=framework` runs each framework's shipped suites against its target, `--scope=all` both, on every framework alike; a path, read from the brand root, picks its target and its files (`targets/backend/test/rules`) |
| `customize` | web | one target | Materialize a default page (`/pricing`) or file (`targets/web/src/_includes/core/head.html`) into a web target so it can diverge |
| `translate` | web | every web target | Translate the built site into every configured language |
| `audit` | web | every web target | Lighthouse over a production build |
| `purge` | web | every web target | Purge the site's Cloudflare zone cache |
| `package` | desktop | every desktop target | Build the installer set (`--quick`: the host platform only) |
| `validate-certs` | desktop | every desktop target | Validate the code-signing prerequisites |
| `publish` | desktop | one target | Publish an already-built tree (a CI leg's step) |
| `release` | desktop | one target | Trigger the Build & Release workflow and follow its run |
| `finalize-release` | desktop | one target | Close the release once the matrix builds finish |
| `launch` | desktop | one target | Open a packaged app with a clean environment |
| `cdp` | desktop | one target | Drive the running dev app over the DevTools protocol |
| `clear` | backend | one target | Clear the backend's caches |
| `serve` | backend | one target | The backend's emulator suite. At the brand root `serve` is `dev`'s alias, so this boots through `omega dev --target=<backend>` |
| `indexes` | backend | every backend target | Sync the deployed Firestore indexes into `firestore.indexes.json` |
| `emulator` | backend | one target | Emulator keep-alive mode |
| `watch` | backend | one target | Hot-reload on framework source changes |
| `stripe` | backend | one target | Forward Stripe webhooks into the local backend |
| `firestore:get` | backend | one target | Firestore utilities (`firestore:get`, `:set`, `:query`, `:delete`) |
| `auth:get` | backend | one target | Auth utilities (`auth:get`, `:list`, `:delete`, `:set-claims`, `:token`) |
| `mcp` | backend | one target | Run the backend's MCP server |
| `migrate:rules` | backend | one target | Migrate a legacy `firestore.rules` onto the compiled model |
| `migrate:markers` | backend | one target | Convert pre-family marker formats to the family grammar |

Every fan-out covers EVERY target type ([#603](https://github.com/omegajs-dev/omega/issues/603)) through ONE lane: each target runs its matching `package.json` script (a framework target's is the `omega <verb>` its scaffold writes), and a target that declares no such script steps aside loudly (naming the target and the verb) instead of failing. `build` and `clean` take `--target=` like `deploy` (and like `dev`, `update` and `test`: one picker on every fan-out, [#780](https://github.com/omegajs-dev/omega/issues/780)), plus `--dry-run` (every target prints the command it would have run and nothing executes), and unlike `deploy` a failing target never stops the rest: nothing is published, so one run names every broken target.

- `translate`, `audit`, `package` and `indexes` take `--dry-run` here the same way: each target's command is printed and nothing runs.

**The test walk covers the brand itself, not only its targets** ([#775](https://github.com/omegajs-dev/omega/issues/775)). Before any target runs, `omega test` runs the suite files under `<brandRoot>/test/e2e/` on the kit's runner, one file at a time (each boots a whole stack), its output passing through the walk's own process into `logs/test.log`, and the summary gives them a `test/e2e` row: a failing case fails the run like a failing target. That lane is the brand's browser proof, driving its real pages against its real local stack (the backend emulator with its seeded personas, plus the real `omega dev`). Each file is a kit suite built on the shared harness, `E2eHarness`, and takes everything but `node:assert/strict` from the brand root's one test door, `@omega.js/manager/test` (`import` or `require()`), since a brand installs the manager and never devkit: its `describe` skips by `e2eSkipReason(process.env)` (a CI run or `OMEGA_SKIP_E2E=1`), `boot()` runs in its `before`, `teardown()` in its `after`, each check is one case under the harness's `E2E_CASE_TIMEOUT`, and a case awaits a promise made in the page through `callPage(page, fn, ...args)` ([testing.md](../shared/testing.md#the-three-verification-tiers-what-runs-when)). Each file is named `*.serial.test.js`, so the kit runs it alone wherever it meets it. A run with no path and no `--filter` runs the whole lane, and a path picks from it (`npx omega test test/e2e/checkout.serial.test.js`); `--target`, `--lane` and `--scope=framework` leave it out. A `test/e2e/` folder with no suite file runs nothing. **The browser comes with the manager**: `@omega.js/manager` carries puppeteer, so a brand installs nothing for the lane, and the flip side is that every brand install downloads a Chrome (~150 MB). A brand that will never run the lane skips that download with `PUPPETEER_SKIP_DOWNLOAD=1` in the environment its `npm install` runs in (CI included); the lane then reports the missing browser by name if it is ever run.

- The manager's test door ships its types, as every framework's does: an editor completes each word, and checks it under `// @ts-check` or `checkJs` ([web's guide](../web/test-framework.md#writing-consumer-tests)).

One flag set shapes the walk, the same `omega test [--target=<names>] [--scope=brand|framework|all] [--filter=<text>] [--pool=<n>] [paths]` every target takes. `--target=<a,b>` is the target picker (a comma list of target NAMES like `web` or `community`, the same word as the folder), every target when left off. `--scope` picks what each target runs: `brand` (left off) its own `test/`, `framework` its framework's shipped `test/` against it, `all` both, brand first; `omega test --target=desktop --scope=framework` is the desktop target's framework suites. The fan-out hands the scope, the paths and every flag it does not own to each target's own `npm run test`, which is `omega test` on every framework. A prefix word (`framework:`, `full:`, `desktop:`, ...) is refused naming `--scope`, and any flag no run takes by name, a mistyped one included, before any target runs. `--pool=<n>` is refused above 1 by a backend, desktop or extension target. `--extended` (real external services) reaches every target. `--lane=<name>` reaches the targets whose framework DECLARES that lane in its package.json `omega.testLanes`; a target that declares none prints one line and the run stays green, because a lane a framework does not serve is not a failure there.

- A PATH is read from the brand root, as every command reads one from the folder it runs in, and picks its target: `npx omega test targets/backend/test/rules` runs the backend alone. Each target is handed only the paths that reach it, spelled from its own folder ([testing.md](../shared/testing.md#the-flags)).
  - A path nothing runs ends the run on 1 before any target starts, one `No test file matches "<as typed>".` line per path, because it is a typo.
- The walk sets `OMEGA_TEST_FANOUT=1` on every run it starts, so a target whose cases the `--filter` matches none of answers with a distinct exit code and counts as a miss, not a failure.
  - A custom target's own script is handed the kit's no-match file for the same answer ([testing.md](../shared/testing.md#brand-root-cp94b)).
  - The run fails when every target missed, since testing nothing is never a green ([#814](https://github.com/omegajs-dev/omega/issues/814)).

The scripts are the named verbs (`omega manage`, `omega dev`, `omega deploy`); a bare `omega` prints help and runs nothing. `npm start`'s boot reconciles the LOCAL lane only (workspace, assets); `npm run manage` is the full setup. There is no per-target setup step to remember ([#675](https://github.com/omegajs-dev/omega/issues/675)): a target's verbs scaffold and heal its framework-owned files on first run, so a brand onboard wrote in a plain folder goes `npm install` → `npm start`. A clone of the [brand template](https://github.com/omegajs-dev/brand-template) goes straight to `npm start`: its first run installs, asks a short wizard, writes the brand over the template's two files and boots the stack ([index.md](index.md#onboarding)). A brand with no targets has nothing to boot, and `npm start` names the command that adds one.

`omega`, `omg`, and `mgr` are the same context-aware dispatcher: at the brand root it runs the manager, which runs each target's own `npm run <verb>`, and inside a target it runs that target's framework CLI for the verbs the framework owns.

Tests follow the layered doctrine in each framework's `docs/<framework>/test-framework.md` (unit for functions, integration for in-package systems, e2e only across framework boundaries; never mock what you can test real).

- A bare `npx omega test` in a target runs the target's own suites, never the framework's.
- `--scope=framework` runs the framework's shipped `test/` against the target, from a published install as from the monorepo, on web, backend, desktop and extension alike; `--scope=all` runs the target's, then the framework's.
- A backend's opt-in `--lane=<name>` is the framework scope too: a lane's suites are the framework's.

## One version for the whole family ([#794](https://github.com/omegajs-dev/omega/issues/794))

Every `@omega.js/*` package in this brand carries the SAME version number, and the
manager writes each one as an exact pin — `"@omega.js/manager"` at the root,
`"@omega.js/<framework>"` in each target. `npm run manage` and `npm start` both
open by comparing what is actually INSTALLED (each target's framework and the
`@omega.js/client` under it) against the manager's own version, and a brand that
has drifted is refused before any service or dev leg runs:

```
the @omega.js family ships ONE version, and this brand is mixed (#794):
  backend: @omega.js/backend 0.4.0, @omega.js/client 0.4.0
  this manager is 0.5.0
  fix: run `omega update` at the brand root: it moves every target together
```

**The fix is always `omega update` at the brand root** — it fans out over
every target AND the root's own `@omega.js/manager` pin, so the whole family
lands on one number (`omega update --dry-run` only reports). Never bump a single
target's version by hand: one target ahead means two copies of
`@omega.js/client` in one brand and one omega.json5 validated by two validators,
which nothing downstream can see. A target linked with a `file:` spec is exempt
(the local era — its version is the monorepo's by construction), and a target
with nothing installed yet is skipped with a line rather than failed:
`npm install` is that fix. An installed `package.json` that cannot be parsed, or
carries no version, is its own refusal naming the file — reinstall.

**The BRAND's own version is a second number, and it has the same rule**
([#869](https://github.com/omegajs-dev/omega/issues/869)): the brand root
`package.json` `version` is the brand's one version, every target's
`package.json` follows it, and `omega bump patch|minor|major` at the brand root
is the ONE writer (a bare `omega bump` prints it). Targets keep a real `version`
field because every tool reads it there (electron-builder, the extension
manifest, npm); what they never do is move on their own. **Every framework's
`omega deploy` refuses a target whose version differs from the root's**, naming
the target and `omega bump`, before it pushes a secret or dispatches anything.
Releasing ONE target after a bump is normal: the desktop ships as 0.1.1 while
the website stays at what it last deployed, and gaps in a target's sequence are
fine (stores and the updater only need "higher than before"). The bump never
commits and never tags: the ship flow owns the `chore(release)` commit.

## Publish a folder to another repo

- A brand's own publisher, such as a theme's release script, takes both of its steps from `@omega.js/manager/github`, the package every brand root installs:

```js
const { ensureRepo, pushFolder } = require('@omega.js/manager/github');

const repo = { owner: 'acme', name: 'acme-theme' };
ensureRepo({ ...repo, private: false, description: 'The Acme theme' });
const { changed } = await pushFolder({ ...repo, dir: 'dist/theme', branch: 'main', message: 'Release 1.2.0', keepHistory: true });
```

- `ensureRepo` creates the repo when it is missing, else brings its visibility, description and homepage to what you pass. It runs through the signed-in `gh`.
- **Pass `keepHistory: true` for a repo people pull from.** Without it a push drops the branch's history, which is what a branch of built files wants.
- `pushFolder` refuses a folder that is missing, empty or all ignored files, a dry run included, since that push would clear the branch.
- The push, its options and its answer: [deploys.md](../shared/deploys.md#the-snapshot-push).

## A script that drives a browser

- `const { resolveChrome } = require('@omega.js/manager/chrome')` answers the Chrome omega's own test lanes start, or fails saying how to get one ([which Chrome](../devkit/index.md#which-chrome)). The driver is the manager's own puppeteer.

## Logs — grep them, never restart

Every verb tees its whole run to a file: truncated on each launch, ANSI-stripped, gitignored. Server state, build errors, test failures and emulator traffic are ALREADY on disk — read them instead of restarting a process or re-running a suite.

| Where | Files |
|---|---|
| brand root | one file per verb: `logs/manage.log` (the manage cycle) · `logs/dev.log` (`npm start`'s dev fan-out across every leg; consecutive duplicate lines collapse to one `  (repeated N×)` note) · `logs/build.log` · `logs/clean.log` · `logs/deploy.log` · `logs/update.log` · `logs/test.log` · `logs/pipeline.log` · `logs/snapshot.log`. A fan-out log holds the walk's OWN verdict; each target's output is in that target's own log |
| any target | `targets/<target>/logs/dev.log`, `logs/build.log`, `logs/test.log` |
| backend, extra | `targets/backend/dist/emulator.log` (the emulator's own traffic), `dist/dev.log`, `logs/firebase-debug.log`, and the emulators' `*-debug.log` at the target's root (the test runner's output is in `logs/test.log`) |
| desktop, extra | `targets/desktop/logs/runtime.log` — the running app itself (packaged builds: the OS log dir) |

```bash
tail -50 targets/web/logs/dev.log                # is the dev server up, what did it last build
grep -i error targets/backend/dist/emulator.log  # what the emulator actually served
```

The mechanism, the retention rule, and the complete path table: [../shared/logging.md](../shared/logging.md).

## Working locally against the framework (upstream-first)

When this brand runs `omega i local` / `omega dev --local`, every `@omega.js/*` dep is linked LIVE from the local framework monorepo — a framework change reflects here instantly. That linkage exists for a reason: real applications expose framework holes. **When you hit a defect or gap that EVERY consumer would face — a broken core style, a missing option, a wrong default — it belongs in the FRAMEWORK (the linked monorepo), not in this brand.** The test: would the next consumer project need the same patch? Then it belongs upstream. **But ask first, always: SURFACE the proposed framework change (what is broken, what you would change, why every consumer needs it) and WAIT for Ian's go before editing the monorepo — or file it as an upstream issue.** Never edit the framework silently as a side effect of brand work. Within reason: brand-specific looks, content, and one-off behavior stay in the brand; framework edits follow the framework's own rules (its docs, its tests). When the link is NOT active (published versions installed), file the gap upstream instead of patching around it locally.

**The guard hook enforces this half of the rule.** A `Write|Edit` to a framework-owned file in this brand is refused by `omega:guard` ([#452](https://github.com/omegajs-dev/omega/issues/452)): generated and vendored files (`node_modules/`, any `dist/`, a generated header) are hard-refused and name the real source to edit, an edit that touches omega's block in a backend's `database.rules.json` is hard-refused too (the brand's own rules, outside the block, are yours to edit, an agent included), and a SHADOW COPY (a file whose path mirrors one the installed framework ships through its override layer) is refused with the upstream-first message. Two exits for the shadow case, both deliberate: file the framework issue, or declare the override with `omega:consumer-override: <reason>` in the file's first five lines (`OMEGA_CONSUMER_OVERRIDE=1` skips it for one session). `omega customize` already writes that marker into what it materializes, so the sanctioned copy needs nothing from you. Your pages under `src/pages/`, your `src/assets/css/main.scss` and `src/assets/js/main.js`, and your backend's `src/index.js` and `firestore.rules` are yours and are never guarded. The checklist line the hook cannot check for you: **a hand-written rule or template that fills a framework hole is a framework issue, not a brand patch.**

## Hard rules

- **Never edit generated output**: `dist/`, `packaged/`, anything gitignored. Edit `src/`, run the build.
- **Never edit `node_modules/`** — framework bugs get fixed in the framework.
- **Secrets never enter omega.json5** — `.env` / `.omega/secrets/` only.
- **Deploys are deliberate**: only `omega deploy` publishes. Commits and pushes never auto-publish. A brand whose folder is NESTED inside another git repo, or whose `@omega.js/*` deps are `file:` links, publishes through the snapshot lane: the verb pushes the brand folder (packed tarballs included) to the brand repo and dispatches the workflow there, so the runner installs what this machine has ([#872](https://github.com/omegajs-dev/omega/issues/872), [../shared/deploys.md](../shared/deploys.md)). An ORG-owned public brand with a desktop target also needs "Allow public repositories" on the org's Actions runner group, which the manage walk checks and fails loudly on ([repo.md](repo.md)).
  - A push of a linked brand also sends the packed omega to the branch `omega-checks`, for the brand's own checks on GitHub ([deploys.md](../shared/deploys.md#the-push-checks-of-a-linked-brand)). That publishes nothing.
- **In a clone where `npm start` never ran, run `npx omega shrink` after `git add`.** The hook that makes the photos of a commit light is not there yet ([pictures.md](../shared/pictures.md#where-the-hook-is)).
- **Whatever a page, a window or a popup shows of a person follows the account**: a binding (`data-omega-bind`), or code in one `omega.auth.listen()` that stays. So a sign-in, a sign-out, a switch of person and a new plan all reach it with no reload. Never read the account once and draw from that ([page-contract.md](../web/page-contract.md#what-a-page-draws-in-code)).
- **Don't start long-running dev processes the user may already be running** (`npm run dev`, emulators) — assume theirs is up and GREP THE LOGS; every surface already wrote its output to disk.
- **Framework-owned file sections** (marked `Default Values` / `OMEGA Rules` blocks) are rewritten by the target's own verbs when they scaffold — put customizations in the marked custom sections only. That block is COMPLETELY managed ([#926](https://github.com/omegajs-dev/omega/issues/926)): whatever the current framework block carries is what your file gets, so a line you type inside it is gone on the next run rather than moved down for you. A `.env` key holding a real value is the one thing that still migrates to `Custom Values`, because that value is your data. One exception, by design: a backend target's `firestore.rules` is YOURS end to end — it is compiled with the framework half into `dist/firestore.rules` (never edit that), and a match block you write whose path names a framework block's is MERGED into it (your condition ANDs onto the framework's, for every op you both name), which is how the brand tightens a framework rule. See [docs/backend/index.md](../backend/index.md) § Firestore rules.
