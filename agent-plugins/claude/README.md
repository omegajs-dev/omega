# OMEGA — the Claude plugin

OMEGA's knowledge for Claude sessions, shipped as a Claude Code plugin from the monorepo that holds the code it describes. Install it and any session working on an OMEGA project gets the current conventions, without the knowledge living in any one developer's personal harness.

## Why it lives here

A skill kept anywhere else is a hand-maintained pointer into a repo that moves on its own schedule — nothing makes the two agree, and nothing notices when they stop. A skill that ships beside the code is version-matched by construction, and it is the same commit that changes the framework and the sentence describing it.

## Install

The plugin has one name, `omega` (plugin id `omega@omega`), declared by the repo-root `.claude-plugin/marketplace.json`. Claude Code keeps one source record per marketplace name for the whole machine, so that record belongs to the machine: omega adds it from GitHub when it is missing and never moves or removes it.

- **A consumer** gets it from GitHub. `omega onboard` offers the machine-wide install in a terminal, and while it is missing `omega manage` prints the install line. On a machine with no `omega` marketplace that line is:

  ```sh
  claude plugin marketplace add omegajs-dev/omega && claude plugin install omega@omega
  ```

  Every brand's committed `.claude/settings.json`, like this monorepo's, carries only `"omega@omega": true`, so a collaborator's session there loads the plugin from their own machine's `omega` marketplace.
- **An omega developer** points their own `omega` marketplace at this checkout, once, by hand, and omega never touches it:

  ```sh
  claude plugin marketplace remove omega   # only when the machine already has one
  claude plugin marketplace add <checkout> && claude plugin install omega@omega
  ```

A marketplace pointed at a checkout loads in place, so an edit here is live at the next session start, or mid-session with `/reload-plugins`; `claude --plugin-dir ./agent-plugins/claude` is only for same-session iteration. The GitHub copy follows releases: `plugin.json`'s `version` is the family version, the release check holds the two together, and `omega manage` runs `claude plugin marketplace update omega` and `claude plugin update omega@omega` when the installed copy is older than the brand's OMEGA. The whole contract: [docs/shared/agent-docs.md](../../docs/shared/agent-docs.md#the-omega-plugin-reaches-every-machine-from-the-right-place).

**The plugin must keep working with older brands.** A brand on an older OMEGA loads the newest published plugin, so a hook never assumes the installed framework's layout: when what it reads is not there, it allows the action.

- The guard, the address hook and the fields hook below read an installed framework, and each fails open on a missing one. Their suites hold that.

## Layout

```
agent-plugins/
└── claude/
    ├── .claude-plugin/plugin.json   the manifest
    ├── .mcp.json                    the one MCP declaration — the @omega.js/mcp-router endpoint
    ├── mcp-router-launch.js         the launcher it names: the router from this folder, then the open project, else an empty tool list
    ├── README.md                    this file
    ├── hooks/                       hooks.json, the inject/gate/guard/address/fields/npx/shape/quality hooks, and lib/ (the shared scope guard, skill map, gate-marker naming, and the reader of a list omega ships)
    └── skills/                      the skills, one directory each (see skills/README.md)
```

`agent-plugins/` is the parent for every coding agent OMEGA ships knowledge to, and `claude/` is the Claude Code one. A second provider gets a sibling directory rather than a rearrangement.

Structure is validated by `scripts/agent-plugins.test.js` at the monorepo root, which runs in `npm test`.

## The inject hook

The plugin carries the mechanism that loads its own skills. `hooks/inject/run.sh` runs on every prompt (`UserPromptSubmit`) and on every subagent spawn (`SubagentStart`, below), reads the project's `package.json` (the working directory's own, else the nearest one up to the git root) and asks the session to invoke the skill for the framework it finds:

| package | skill |
|---|---|
| `@omega.js/web` | `omega:web` |
| `@omega.js/backend` | `omega:backend` |
| `@omega.js/desktop` | `omega:desktop` |
| `@omega.js/extension` | `omega:extension` |
| `@omega.js/manager` | `omega:manager` |
| `@omega.js/client` | `omega:client` — the project's own `name` only |
| `omega` (the monorepo root) | `omega:main` — the project's own `name` only |

Every row also matches the manifest's own `name`, which is what covers working inside a `packages/<pkg>` directory in this monorepo. `@omega.js/client` is the exception the other way: the runtime is embedded by web, desktop, and extension, so a dependency on it says nothing about what the session is working on — only being the package asks for its skill.

**At a brand root, the nearest manifest is not the answer.** It carries `@omega.js/manager` alone, so a session at a brand root used to hear about the manager and nothing about the targets it was there to build. The hook now recognizes a brand — a directory carrying `config/omega.json5`, or one whose manifest depends on `@omega.js/manager`, found by walking up to the git root — and reads the level below it: `config/omega.json5`'s `targets` keys AND every `targets/*/package.json` (plus the `functions/package.json` a Firebase backend keeps its framework in). The whole set comes back at once: `omega:main` and `omega:manager` always, plus one `omega:<framework>` per target. A target no framework owns (`type: 'custom'`) and `mobile` (parked) map to nothing.

A brand injection also names the framework map (the brand `AGENTS.md` import chain, through `node_modules/@omega.js/manager/AGENTS.md`) as required reading BEFORE the first edit, which is what the gate hook below enforces.

Each skill is asked for once per session per SKILL (a marker file under `TMPDIR`, keyed on the session id), so a target that appears mid-session still gets its own line while the skills already asked for stay quiet. The hook fails open — no `package.json`, unparseable JSON, an unreadable config, no `jq`, and it exits silently without touching the prompt. Behavior is covered by `scripts/agent-plugins-inject.test.js`, which runs the script directly against fixture projects.

**Subagents get the same answer as paths.** `hooks.json` also registers the script on `SubagentStart` with the argument `subagent` and no matcher, so every spawned agent runs the same detection against its own `cwd` (a spawn carries no prompt). A subagent may have no Skill tool, so it is handed each skill's `SKILL.md` path under `CLAUDE_PLUGIN_ROOT` to read instead, in the shape the dotfiles `claude:skill-loader` hook emits too:

```
OMEGA project detected. Read these skills with the Read tool before working (a subagent may have no Skill tool):
- omega:web: <plugin root>/skills/web/SKILL.md
- omega:manager: <plugin root>/skills/manager/SKILL.md
```

At a brand root the framework-map line follows, and the text always ends on the gate's `mark.sh` command with the session id filled in, so an agent that read a skill can record it and pass the gate below. The marker keys on the session id plus the subagent's `agent_id`: each agent gets its copy once, and the main chat's own once-per-session injection is untouched. Covered by `scripts/agent-plugins-subagent.test.js`, which shares its fixtures with the other agent-plugins suites through `scripts/agent-plugins-fixtures.js`.

## The gate hook

Injecting a line only SUGGESTS a skill, and a session that skipped the line built a whole `targets/web` app without ever loading `omega:web`: hand-rolled markup, and a documented validator rule filed as a framework bug. So the skills are enforced. `hooks/gate/run.sh` serves two events from one script (the surface question has ONE answer) and refuses a write to a surface whose skill was never invoked:

| Surface written or edited | Gated on |
|---|---|
| `<brand>/targets/<t>/**` | that target's framework skill, read from its own `package.json` (a custom target gates on nothing) |
| `<brand>/config/omega.json5` | `omega:manager` — the file the manage walk reconciles |
| `<monorepo>/packages/<pkg>/**`, where the manifest IS `@omega.js/<pkg>` | that package's skill: `omega:web`, `omega:backend`, `omega:desktop`, `omega:extension`, `omega:client`, `omega:manager` |
| a WEB theme surface, on top of the row above: the packaged `themes/**`, a website target's `themes/**` or `src/themes/**`, its `src/_sections/**` and `src/_components/**` (one override lane), and its `src/assets/css/main.scss` | `omega:theme` IN ADDITION to that surface's own skill: the cascade has its own contract, and it is a web mechanism, so a `themes/` dir in a backend target is not one |
| a theme every website shares: `<brand>/themes/**`, and a company tree's `themes/**` | `omega:web` and `omega:theme`, as a website target's own theme does |
| a company's backend code: `company/targets/<t>/src/` in `routes/`, `schemas/`, `hooks/` and `jobs/` | `omega:backend` |

A surface can therefore answer with MORE than one skill, and the gate refuses until EVERY one of them has been invoked — a half-loaded theme edit is refused naming only what is still missing. The inject hook wires none of this: it answers "what does this PROJECT run?" from manifest deps and config target keys, never from a path, so a skill that fires on a surface rather than a package has nothing to add there.

Everything else is free: docs, scripts, the plugin's own files, a brand's root files, a `packages/` directory in somebody else's repo, and every internal package with no skill (`devkit`, `config`, `account`, `analytics`, `monitoring`, `template-kit`, `mcp-router`). Read-only tools are never in scope — the matcher is `Write|Edit`, so reading the code before loading the skill is exactly right.

On `PostToolUse` (matcher `Skill`) the hook records every skill the session invoked, in either spelling — the namespaced `omega:web` or the bare `web` the plugin namespaces. On `PreToolUse` (`Write|Edit`) an unrecorded surface exits 2 with the skill to invoke, so the model is told what to do rather than what it did wrong. Markers live under `TMPDIR/omega-gate`, keyed on the session id.

**Two lanes record the read, and only two.** In the main chat the agent has a Skill tool, so invoking `omega:web` records itself and nothing else is needed. An agent with NO Skill tool (the workkit worker class writes its files through Bash, which a `Write|Edit` matcher never sees) reads the guide its brief names, then runs the ONE sanctioned command: `hooks/gate/mark.sh omega:web` (either spelling the Skill event takes, `omega:web` or bare `web`), which writes the same marker through the same lib (`hooks/lib/omega-gate.sh`) and prints the path it wrote. The script lives at `agent-plugins/claude/hooks/gate/mark.sh` in this monorepo, and under the loaded plugin's root anywhere else (the inject hook prints its full path). It takes the session id from `--session <id>` when given (explicit beats ambient), else from `$CLAUDE_SESSION_ID`, else `$CLAUDE_CODE_SESSION_ID`; with none it exits 1 with its usage. Writing a marker by hand, or running `mark.sh` before reading the guide, is a process breach rather than a third lane: the gate is a reading contract, not a lock to pick, and the verifier checks that the worker's report names the guide it read. The gate itself stays a MAIN-CHAT guard on purpose: it does not try to match the paths a heredoc, `sed`, or a python one-liner targets, because best-effort path parsing misses more than it catches ([#760](https://github.com/omegajs-dev/omega/issues/760)).

The gate and the inject hook read ONE table: `hooks/lib/omega-skills.sh`, which owns the framework → skill map, the brand walk, the JSON5 target-key scan, and the surface lookup — so the hook that ASKS for a skill and the hook that REFUSES an edit without it agree on the map itself. They can still ask different questions of it: inject reads the config's target keys too, while the gate resolves a target from its own manifest alone, so a target declared in `omega.json5` before its directory exists is asked for and not gated. That is fail-open by design — the gate refuses only what it can positively identify. Fail-open throughout: no `jq`, an unreadable manifest or config, an unusable marker directory, and the gate lets the write through. Covered by `scripts/agent-plugins-gate.test.js`.

## The shape hook

Where a test lives and what it is called is mechanical, so it is checked rather than remembered. `hooks/shape/run.sh` runs on `PreToolUse` (`Write|Edit`) and refuses a test file written in one of the three shapes that are always wrong in this ecosystem: a `__tests__/` path segment, a `*.spec.*` filename (`.js`, `.ts`, `.mjs`, `.cjs`), and a `test/tests/` nesting. The refusal exits 2 naming the file and the one right shape, `test/<subject>/<name>.test.js`. The mirrored suite shape it guards is [docs/shared/testing.md](../../docs/shared/testing.md)'s; the LAYER a test belongs on stays judgment, and the hook never asks.

Any other write leaves on the hook's first check, and a test-shaped one is policed only inside a project that is or depends on `@omega.js/*`: the same scope guard the quality hook sources, `hooks/lib/omega-scope.sh`. Fail-open throughout: no `jq`, no file path, no readable scope lib, and the write goes through. Covered by `scripts/agent-plugins-shape.test.js`.

## The guard hook

The gate makes a session READ the framework docs; the guard makes it act on them. `hooks/guard/run.sh` runs on `PreToolUse` (`Write|Edit`) beside the gate and refuses an edit to a framework-owned file inside a CONSUMER BRAND — the upstream-first rule as a mechanism, because "a framework hole gets a framework issue, never a consumer patch" had to be restated three times in one migration session before the hand-written rules and templates stopped landing ([#452](https://github.com/omegajs-dev/omega/issues/452)). Two classes:

| Class | What it catches | Escape |
|---|---|---|
| 1. Generated or vendored | any path under `node_modules/`, any `dist/` tree, a file whose first 20 lines say `GENERATED FILE` + `DO NOT EDIT` or `Generated by @omega.js/`, and an edit that adds, changes or removes [omega's block](../../docs/backend/index.md#realtime-database-rules-omegas-block) in `database.rules.json` | none: the message names the real source to edit instead (the config, the build source), and for `database.rules.json` says that the brand's own rules go outside the block |
| 2. Shadow copies | a brand file whose path mirrors a file the installed framework ships through its OVERRIDE LAYER | `omega:consumer-override: <reason>` in the file's first 5 lines, in any comment syntax (`//`, `#`, `<!--`, `{#`, `/*`), or `OMEGA_CONSUMER_OVERRIDE=1` for the session |

- **An agent may edit a brand's own rules in `database.rules.json`.** The hook works out the text the file will hold after the edit, and compares omega's block in it with the one there now. The same text passes; any other is refused.
  - A file with no block, or no file yet, has nothing of omega's to change, so any edit that brings no block in passes. A verb writes the block, never an agent.

The shadow map is read from the LIVE install (`<brand>/node_modules/@omega.js/<framework>/`), never a hardcoded list, so the knowledge matches the version the brand actually runs. ONE table in the hook holds the lookup roots — `<framework>|<consumer prefix, relative to the target root>|<framework root>`, one row per real override-layer root:

| Framework | Consumer prefix | Framework roots |
|---|---|---|
| `web` | `src/_layouts/` | `core/_layouts/`, `themes/*/_layouts/` |
| `web` | `src/_includes/` | `core/_includes/`, `themes/*/_includes/` |
| `web` | `src/_sections/` | `themes/*/_sections/` |
| `web` | `src/_components/` | `themes/*/_components/` |
| `web` | `src/assets/css/` | `core/css/`, `themes/*/css/` |
| `backend` | `src/routes/` | `dist/omega/routes/` |
| `backend` | `src/schemas/` | `dist/omega/schemas/` |
| `backend` | (the target root) | `templates/` |

The web rows mirror `packages/web/src/overrides.js` `overrideLanes()` (sections, includes, css) plus the engine's layered `_layouts`: the MECHANISM lanes, where first-layer-wins resolution means a consumer file genuinely takes the framework's place. Sections sit in the theme layers only, because core ships none. The backend rows are the two lanes that really replace a framework file BY NAME (`packages/backend/src/omega/index.js` resolves a consumer route or schema of the same name and method over the framework's), plus the framework half of the rules that ships in `templates/`. They read `dist/`, the one tree a registry install and a linked checkout both carry: the package publishes `dist/`, never `src/`.

**Pages are never guarded.** `src/pages/` is CONTENT: the designed place for a brand to write its own homepage, about page and pricing page, whether or not the framework ships a default of that name. There is no `defaults/` row and no page row. **There is no js row either**, because page and layout modules are a UNION ([#624](https://github.com/omegajs-dev/omega/issues/624) — every layer's file runs, in layer order) rather than a shadow, so a brand's `src/assets/js/pages/blog.js` replaces nothing.

What is exempt is exempt by name, and each name is traceable to a document:

- **The consumer's own entry files**, which the docs hand to the brand outright: `src/assets/css/main.scss` ([docs/shared/theming.md](../../docs/shared/theming.md) § Consumer customization, tier 1), plus `src/assets/js/main.js` and `src/assets/js/first-paint.js` ([docs/web/index.md](../../docs/web/index.md) — the one REPLACE-with-extend lane, where a consumer file reaches the framework's through `omega:main`). Owning one of those IS the documented recipe, so the guard never asks about it.
- **The backend seeds** the target checks (`omega test`) write once and the brand owns from then on, each healed by a check in `@omega.js/backend`'s `src/cli/commands/setup-tests/`: `firestore.rules`, `storage.rules`, `firebase.json`, `firestore.indexes.json`, `remoteconfig.template.json`, `public/` and `config/`.
- **`database.rules.json`**, which every verb writes when it is missing: class 1 alone judges it, by omega's block.

**Desktop and extension have no rows at all**, and that is a finding rather than an omission: neither framework ships an override layer. Their `src/defaults/` tree is scaffolded ONCE and the brand owns every file in it afterwards — `src/main.js`, `gulpfile.js`, `hooks/build/pre.js` are yours by design — so there is nothing there for a brand file to shadow.

`omega customize` closes the loop from the other side: materializing a file writes the `omega:consumer-override:` marker into its own provenance header (`packages/web/src/overrides.js` `provenanceHeader()`), so the sanctioned way to take a copy produces a file the guard already accepts.

The monorepo itself is exempt — `packages/` is the framework's own source and `brands/` are the crew's fixtures — found by walking to the git root for a manifest named `omega` beside a `packages/` directory, which is what keeps a brand fixture from answering first. Everything else fails open: no `jq`, no brand root, no framework in the target's manifest, no install to read, and the write goes through. Covered by `scripts/agent-plugins-guard.test.js`.

## The address hook

A brand's API lives at `api.<brand>`, behind Cloudflare, with its firewall, its limits and its logs. A call to a function's raw address goes around all three. `hooks/address/run.sh` runs on `PreToolUse` (`Write|Edit`) beside the guard and refuses a write that adds one, in a brand and in omega itself:

```
omega:address: <file> would call a function by its raw address (<found>), which goes around Cloudflare.
This brand's own backend: omega.request('/route'), or omega.getApiUrl() on the backend.
```

- The lines under the first one name the right way for each case: the brand's own backend, another brand, an outside service, and work that takes longer than 60 seconds.
- **One list says what to look for and what to use instead**, devkit's [`function-addresses.json`](../../packages/devkit/src/function-addresses.json). The hook reads it from omega's own source here, and in a brand from the omega installed there. The [check every target runs](../../docs/backend/environment-detection.md#never-a-functions-raw-address) and omega's own suite read the same file.
- It looks for an address on `cloudfunctions.net` or `run.app`, a whole address on `web.app` or `firebaseapp.com`, Firebase's `httpsCallable`, and the names `getFunctionsUrl`, `project.functionsUrl` and `OMEGA_FUNCTIONS_URL`.
- It compares the whole file before the write with the whole file after it, and refuses when there are more after. A file that holds one can still be edited, and one can be taken out.
- **What passes**: a script, an `.html` or a `.liquid` file is looked at, and every other kind passes. So does a test: a `*.test.*` file, or one under a folder named `test`.
- A brand's own `workers/` folder, and its company's, may name a function's raw address, since that call comes from Cloudflare itself. omega's own exceptions stand in the list's `allow`, each with its reason.
- **A comment passes in both.** The hook goes line by line: a comment behind code still counts there, and so does the middle line of a block comment that opens with no `*`. The check of a target passes those too.
- **What it does not see**, so a review looks for it: an address put together from parts, one read from a config or a `.env`, and a file a shell command wrote. The check finds that file at the next `omega dev`, `build`, `test` or `deploy`.
- No marker and no variable switches it off. It fails open: no `jq`, a project without omega, or an omega with no such list, and the write goes through.
- Covered by `scripts/agent-plugins-address.test.js`. `scripts/function-addresses.test.js` holds omega's own source to the same list, and fails on an exception that is no longer needed.

## The fields hook

[The fields every document shares](../../docs/backend/firestore.md#the-fields-every-document-shares) have one name in every OMEGA database, such as `owner` for a document's person. `hooks/fields/run.sh` runs on `PreToolUse` (`Write|Edit`) beside the address hook and refuses a write that brings another name in, in a brand and in omega itself:

```
omega:fields: <file> names userId, which is called owner in every OMEGA database.
The id of the person the document belongs to, or null when it belongs to nobody.
The list: packages/config/src/records.json in omega. Docs: docs/backend/firestore.md.
```

- **One list says the names**, config's [`records.json`](../../packages/config/src/records.json). The hook reads it from omega's own source here, and in a brand from the omega installed there. [A new field](../../docs/backend/firestore.md#a-field-for-the-list) is one entry in it.
- [`omega test`](../../docs/backend/test-framework.md#the-check-of-the-documents) holds the stored documents to the same file.
- What it reads goes by the kind of file:

| File | What it reads |
|---|---|
| A script, a page's and a test's too | The field that `.where()`, `.orderBy()` and `.orderByChild()` ask for. The first level of an object that `.set()`, `.create()`, `.add()` or `.update()` stores on a document, a batch, a transaction or a writer, or `.push()` behind a `.ref()` |
| `firestore.rules` | A field of a document's data, behind a dot, in brackets or in `.get('...')`, and a list of keys |
| `database.rules.json` | `child('...')`, `orderByChild` and `.indexOn`, outside omega's own block |
| `firestore.indexes.json` | `fieldPath` |

- **It knows a document by the last word of its name**: `ref`, `doc`, `collection`, `subcollection`, `batch` or `transaction`, as in `userRef`. `t`, `tx`, `txn` and `trx` count too.
  - Of the writers it knows `writer`, `bulkWriter`, `batchWriter`, `dbWriter` and `firestoreWriter`.
  - A part of a page is no document, such as `formRef`, `inputRef` or `modalRef`. Neither is a kind of file: `pdfDoc`, `xmlDoc`, `htmlDoc`, `svgDoc` or `iframeDoc`.
- **Some names are wrong only beside a person's id**, a value that ends in `uid`, `userId` or `ownerId`: `author: user.uid` is refused, and `author: 'Ada'` passes.
- It compares the whole file before the write with the whole file after it, and refuses when there are more after. A file that holds one can still be edited, and one can be taken out.
- **What passes**: a comment, every other kind of file, a call that stores no document (`ctx.respond({ uid })`), and a name below the first level (`auth: { uid }`).
- **What it does not see**, so a review looks for it: an object put together before the call that stores it, and a file a shell command wrote. `omega test` finds what the suites store of them.
  - Nor a store on a name that does not say it is a document. A stored form in `formRef`, any other writer, and `userref` in one word are such names.
- Nor does it know the id a document stands under, so `docId` with that id in it is for `omega test` alone.
- No marker and no variable switches it off. It fails open: no `jq`, a project without omega, or an omega with no such list, and the write goes through.
- Covered by `scripts/agent-plugins-fields.test.js`.

## The npx hook

`npx omega` with no local bin is a registry fetch. npx downloads the public npm package named `omega`, a stranger's project, and runs it with the shell's environment. A human gets npx's own "Need to install omega@1.1.1, ok to proceed?" prompt; an agent's Bash tool has no terminal, so npx auto-installs instead of asking, which is how a runner spent 30 minutes running a stranger's CLI with the workflow secrets in env ([#872](https://github.com/omegajs-dev/omega/issues/872), [#881](https://github.com/omegajs-dev/omega/issues/881)).

`hooks/npx/run.sh` runs on `PreToolUse` with matcher `Bash`, its own entry beside the `Write|Edit` one. It reads `tool_input.command`, splits it on the shell's separators so each segment starts with the program it runs, and refuses when a segment invokes `omega`, `omg` or `mgr` through `npx` or `npm exec` and no `node_modules/.bin/omega` resolves walking up from the working directory to the git root:

```
omega:npx: no framework installed here, so this would be a registry fetch.
Looked for node_modules/.bin/omega from <dir> up to the git root.
Fix: run the install first, or run the package's own bin by path.
The local-install contract: docs/shared/local-dev.md.
```

The working directory is the one a leading absolute `cd <dir> &&` lands in, else the `cwd` the event carries, else the hook's own. Flags between the runner and the bin name are skipped (`npx --no-install omega`, `npx -y omega`, `npm exec -- omega`), and leading `VAR=value` assignments too. A VERSION spec rides the bin name (`npx omega@latest`, `npm exec -- mgr@1.2.3`), which is the most direct registry fetch of the lot, so it is refused on the same terms. The monorepo is not exempt: an installed tree passes there like anywhere else, and a bare `npx omega` inside `packages/<framework>` is a session rule the hook does not try to replace.

- **Text is read as text**: what stands in quotes, in a here-doc's body or in a comment. So a command that only MENTIONS `npx omega` passes (`gh issue comment 5 --body "first; npx omega deploy"`).
  - A run beside such text is still refused: after the closing quote, after the here-doc's end line, or before a quote left open.
  - A quote mark inside a quoted `${...}` (`"${x//'"'/}"`) and a `#` right behind the `)` of a `$(...)` (`$(date)#tag`) are part of their word, so a run behind them is refused too.
  - Quotes on the words themselves change nothing (`npx "omega"`).
- **A script handed to a shell as text is read like the command itself**, its own quotes, comments, here-docs and inner shells included. The shell is `bash`, `sh`, `zsh` or `dash`, by name or by path, and the first word of its part of the command, after any `VAR=value`.
  - With `-c`, alone or joined (`bash -lc "..."`), the script is the first word behind the options. The words behind it are its arguments, so they stay text.
  - `eval` runs all its words.
  - A here-doc or a here-string (`bash <<EOF`, `bash <<<"..."`) is the script when the shell has no `-c` and runs no script file. Else it is input, so it stays text.
  - A `cd` in a script counts for that script alone. One in `eval` counts for what follows it too.
  - `ssh host "..."` and `docker run <image> sh -c "..."` run somewhere else, so they pass.
- **A `$(...)` and a backtick pair are commands wherever the shell runs them**: inside double quotes, and in the body of a here-doc whose end word is not quoted (`<<EOF`). So a run behind a separator or on its own line in one is refused, a Markdown code fence in a double-quoted `--body` included. To post such text, use single quotes, `<<'EOF'` or escaped backticks.
- **What it misses, and lets through:**
  - no `jq` or no `awk`, no command, unparsable stdin, a working directory that is not absolute, and a relative `cd` hop;
  - the bin name behind an option's value (`npx -p <pkg> omega`);
  - a run, or a shell, that is not the first word of its part: behind `then`, `do`, `time`, `env`, `sudo`, `exec` or `nohup`, or first in a group, a `$(...)`, a `<(...)` or a backtick pair;
  - a run behind an assignment whose `$(...)` holds a space (`X=$(date +%s) npx omega build`);
  - another shell (`ksh -c`, `fish -c`) and one named by a variable (`$SHELL -c`);
  - a script behind an option it does not know (`bash --rcfile <file> -c "..."`, `eval -- "..."`);
  - a script that comes through a pipe (`echo "..." | bash`), or from a variable, a file or another command's output;
  - a here-doc behind a redirect (`bash > out.log <<EOF`), on a numbered input (`bash 0<<EOF`) or read as a file (`bash /dev/stdin <<EOF`);
  - a `cd` further on in a group or a `$(...)`, which is read as if it counted for what follows (`(true; cd <dir>); npx omega build`).
- Covered by `scripts/agent-plugins-npx.test.js`.

## The quality hook

The four quality skills do not wait to be remembered. `hooks/quality/run.sh` names them off the files a session actually edits:

| Surface written or edited | Skills asked for |
|---|---|
| a page (`*/pages/*.html`, `*/pages/*.md`), a layout, a `.liquid` template | `omega:seo`, `omega:accessibility` |
| the core head/foot chrome | `omega:seo`, `omega:accessibility` |
| an include, section, or component partial; page/core JS | `omega:accessibility` |
| `.scss` / `.css` | `omega:accessibility`, `omega:brandcheck` |
| `omega.json5`, section data JSON, a section schema | `omega:brandcheck` |
| a web flow page or auth module (`*/core/js/pages/*`, `*/core/js/libs/auth/*`) | `omega:analytics` (plus `omega:accessibility` from the core-JS row) |
| a backend payment route, payments-webhook or auth event | `omega:analytics` |
| the analytics package itself (`*/packages/analytics/*`) | `omega:analytics` |

On `PostToolUse` (Write|Edit) a match names its skills, once per session per skill. Nothing runs on `Stop`: a reply is never held back for a checklist. Same scope guard as the shape hook, literally: both source `hooks/lib/omega-scope.sh`, which walks up from the edited file to the nearest `package.json` (stopping at the git root) and answers whether that project is or depends on `@omega.js/*`. The inject hook asks a different question (a project from a cwd, with its `functions/` manifest joined in) and keeps its own walk. Fail-open throughout. Covered by `scripts/agent-plugins-quality.test.js`.

## What is here, and what is not built yet

Fourteen skills: `main` (the hub: the package roster, the docs topology, the brand map, where project state lives), one router per package a session works in (`web`, `backend`, `desktop`, `extension`, `client`, `manager`), `browser` (driving the MCP router's Chrome upstreams), `init` (starts a brand from an empty folder, or reports the one a folder holds, through `omega status --json`), the four quality checklists (`seo`, `accessibility`, `brandcheck`, `analytics`) the quality hook fires on the surfaces they own, and `theme` (the cascade's own checklist), which the GATE fires on the theme surfaces in the table above rather than the quality hook. Each one names where the knowledge lives, in the monorepo and in a consumer project, and carries only the handful of rules a session needs before it knows which document to open. One thing is still open.

**The staleness mechanism.** This is the point of the move, not a bonus. Whatever ships needs something that fails when a skill names an export, a path, a config key, or a CLI command the code no longer has. A test in this repo is the strongest form; a generated section is next; a review trigger tied to a release is the floor. A plugin that goes stale quietly has only relocated the problem.
