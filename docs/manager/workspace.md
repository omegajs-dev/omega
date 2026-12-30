# The workspace service — the brand monorepo itself

The `workspace` service runs FIRST in every walk, and on the boot lane too: everything
downstream assumes a sane brand monorepo. It reconciles the repo's own shape — root
`package.json` workspaces, a dir per enabled target, config health, the Node version, the
agent-docs chain, the `.env` files — and it is the one service that touches no network at all.

## What it reconciles

Under `--dry-run` every operation below prints its plan line and writes nothing: not the brand files, not the retired-link removal ([#971](https://github.com/omegajs-dev/omega/issues/971)).

| Operation | What it does |
|---|---|
| `structure` | Root `package.json` declares `targets/*` and every enabled target has its dir. A dir mapping to no target WARNS; a declared target with no dir is an ERROR naming the dir to create. The dir IS the key: `targets.<name>` lives in `targets/<name>` ([#886](https://github.com/omegajs-dev/omega/issues/886)). |
| `config` | `config/omega.json5` loads and validates. A brand file that fails to load or validate is an ERROR — there is nothing sound to reconcile against. Per-target findings are warnings; each framework's own audit is the hard gate for its surface. |
| `defaults` | Names each line of the brand file that holds omega's own default over another answer of its company, for the owner to delete ([company.md](company.md#lines-that-hide-a-company-answer)). It writes nothing: no default goes into a config file ([config.md](../shared/config.md#defaults)). |
| `company` | The ONE key that joins this brand to its company ([#677](https://github.com/omegajs-dev/omega/issues/677)) is asked when the brand file carries none, in the same words `omega onboard` uses. An answer ends this service there and starts the run again with the company ([company.md](company.md#the-one-key)). A blank answer is the standalone brand and writes nothing (the next run asks again); a headless run never asks. |
| `gitignore` | The brand root `.gitignore` (and the company tree's, when the brand names a company) is the marked file: its `Default Values` section is the framework's list (one home, `src/lib/gitignore.js`, which the onboard and `company init` scaffolds write too), rewritten every manage; `Custom Values` is kept verbatim. A file from before the markers converges once: the framework's lines and their old headers go to Default, every other line lands under Custom, nothing duplicated. The secrets, the manager state, the run logs and Claude Code's machine-private `.claude/settings.local.json` never get committed. |
| `gitattributes` | The brand root `.gitattributes` is a marked file too, healed the same way: its `Default Values` section lists the files that are content (one home, `@omega.js/devkit/gitattributes`, which the onboard scaffold writes too), so they [need no test](../shared/testing.md#what-needs-no-test-in-a-brand). A company tree gets none. |
| `scripts` | Root `package.json` carries a `manage` and a `deploy` script, each minted when missing (`omega manage`, `omega deploy`); no existing root value is rewritten; each framework target's scripts sync to the scripts its framework writes: one `"<verb>": "omega <verb>"` per fan-out verb (`fanout: 'each'`) the framework owns, derived from the verb table (`@omega.js/devkit/verb-scripts`, [#985](https://github.com/omegajs-dev/omega/issues/985)), plus `"start": "omega dev"` from the `dev` row, with the framework's `projectScripts` declaration merged over them. Those standard keys are FRAMEWORK-owned ([#689](https://github.com/omegajs-dev/omega/issues/689)): the walk and the framework's own ensureTarget both rewrite them to the defaults on every run, so a hand-edited standard script heals instead of drifting; customize behavior through hook points, never by editing one. Keys the framework never writes are the consumer's own and are never touched. The walk runs it at all as the onboard→dev cycle break (#675): the dev fan-out reaches those verbs THROUGH these scripts. Exceptions: a custom target maps to no framework, so it is skipped whole (#603); a custom-server backend is skipped PER KEY (#584): it owns `start` and `deploy` (the scripts running a verb its mode refuses, `dev` and `deploy`, named by the framework's scaffold entry as `CUSTOM_OWNED_SCRIPTS`, derived from its `FIREBASE_ONLY_VERBS`), which are never written and never scaffolded, while `test` and every other script stay framework-owned. Script VALUES only; no other key is touched. |
| `node` | Writes the config's `node.toolchain` at the brand root, never inside a target: `v24` in `.nvmrc`, `^24` in `package.json` as `devEngines.runtime`, so npm refuses any other version. Other keys are kept. Writer: `@omega.js/devkit/node-pins`, shared with a framework used alone. With no readable root `package.json` it steps aside. |
| `agents` | The brand's agent-docs chain: root `AGENTS.md` imports `node_modules/@omega.js/manager/AGENTS.md` in its `Default Values` section. The `Custom Values` section is preserved; an unmarked file converges with every line but the import under Custom; no `CLAUDE.md` is written or read. |
| `claude-settings` | The brand's two Claude settings files turn the omega plugin on and declare no marketplace, then the machine's install is checked (below). |
| `workflows` | Deletes the brand root's composed `.github/workflows/<target>-*.yml` for targets the config no longer enables ([#636](https://github.com/omegajs-dev/omega/issues/636)). Only files carrying the GENERATED header AND the composed name — the brand's own workflows share that dir and are never candidates. The target's DIR is left alone. |
| `push-checks` | Lets the checks GitHub runs on a push install omega, in a linked brand that uses workkit: the pre-push hook that sends the packed omega, and the settings line that lays it over the runner's checkout ([below](#the-push-checks-op)). |
| `commit-hook` | Writes the pre-commit hook that makes the photos of a commit light and stops one with a file too large for git ([pictures.md](../shared/pictures.md)), in every brand with a repo of its own ([below](#the-two-git-hooks)). |
| `env-keys` | Mints the env schema's `generated` keys into the brand `.env` when the cascade has none ([#569](https://github.com/omegajs-dev/omega/issues/569)). |
| `env-order` | Converges the brand (and company) `.env` onto the marker sections: a `Default Values` section the framework rewrites on every run (the canonical groups and their `# KEY=""` placeholders, every set value kept on its key's line), then a `Custom Values` section kept verbatim, where a key the framework does not know lives. The `.env.<environment>` overlays beside it are a human's hand-picked few, not a canonical inventory, so nothing converges them. |
| `env-rules` | Names the keys the brand's own config, or another key of its, made mandatory and nobody filled in ([#626](https://github.com/omegajs-dev/omega/issues/626)), and a desktop signing file that cannot be used: a typed path that names no file or climbs out with `../`, or a certificate its password does not open. |
| `translation-sdk` | A translating web target declares + installs `@anthropic-ai/claude-agent-sdk` ([#168](https://github.com/omegajs-dev/omega/issues/168)). |

## Config and credentials

No credential of its own. Only the `claude-settings` op reaches the network, through the `claude` CLI's plugin update, and only on the full walk (never the boot lane). It reads `targets` (which dirs
must exist), the whole of `config/omega.json5` (the `config` and `defaults` ops), and each
target's own config for the translation check.

## The `.env` ops, and why presence is judged on the RESOLVED value

- `env-keys` and `env-rules` read the run's env, `context.options.env` (default `process.env`), as every service does, never the brand file alone.
  - `manage.js` already layered it as shell > brand `.env` > company `.env`, each of those overlaid by its own `.env.<environment>` file ([#586](https://github.com/omegajs-dev/omega/issues/586)).
  - So a brand of a company never shadows its company's value with a freshly minted one, and neither does a brand whose value lives only in an overlay.
- A minted value lands in that same env object too, so the same run's builds compose it: the key is live one manage after the gap, not two.
- Values are never printed; the run says WHICH key it minted.

`env-order` leaves a file untouched with a note when converging it would change a value
the loader reads: a line dotenv reads another way (e.g. `KEY: value`). Multi-line values and duplicated keys converge. `env-rules` WARNS and never fails: a half-configured brand is a normal step
on the way to a configured one, and the lanes that truly cannot proceed (a production
backend boot) refuse on their own. Its rules are evaluated per enabled target against that
target's resolved config, so a per-surface key is judged where the services write it — and
a TARGET-LESS rule (a service's own key, like `SENTRY_AUTH_TOKEN`) is owed when its config
path is truthy in the brand root or in ANY enabled target's resolved config
([#683](https://github.com/omegajs-dev/omega/issues/683)), because that is where the
service wrote the value that requires it.

## The `claude-settings` op

The `claude-settings` op writes the OTHER half of a brand's agent setup: the omega plugin on in every session in the brand. The one plugin name, and why a brand never declares its marketplace: [agent-docs.md](../shared/agent-docs.md#the-omega-plugin-reaches-every-machine-from-the-right-place).

- **The committed `.claude/settings.json`** carries `"omega@omega": true` under `enabledPlugins` and no marketplace declaration. The same for every brand, linked or live.
  - A file in an older shape loses every omega key: an `omega` entry under `extraKnownMarketplaces`, the plugin under another marketplace name, and that marketplace's declaration.
  - That declaration is kept while another plugin key, on or off, still names it.
- **The private `.claude/settings.local.json`** carries no omega key: an older file loses its omega keys, and a file left empty is removed. The brand `.gitignore` lists the file.
- **The machine**, on the full walk only: never on a dry run, and never on the boot lane, so `npm start` writes the two files and spawns no `claude`. The walk reads the machine once (`claude --version`, `claude plugin marketplace list --json`, `claude plugin list --json`) and acts on that read. With Claude Code on the machine and `omega@omega` not installed for the user, one line names the install commands (the marketplace add only when the machine has no `omega` record); installed but older than this OMEGA, the op runs `claude plugin marketplace update omega` and `claude plugin update omega@omega` (`src/lib/claude-machine.js`). The machine's `omega` marketplace record is never moved or removed. A failing `claude` warns and the walk goes on.

Verdicts: the committed file is `created`, `healed`, `present` or `invalid`; the private file is `removed`, `absent` or `invalid`. Only the omega keys are written, every other key in either file is kept, a correct file is not rewritten, and a file that does not parse is reported, never overwritten (`src/lib/claude-settings.js`, pinned by `test/services/workspace/claude-settings.test.js`). `omega i local` and `omega i live` run the same writer right after the flip.

## The two git hooks

| The op | Its hook | Which brand has it | What it starts |
|---|---|---|---|
| `commit-hook` | `pre-commit` | Every one with a repo of its own, linked or not, with workkit or without | `omega shrink`, for a commit that has a file over 200 kB, and one that is no text ([pictures.md](../shared/pictures.md#where-the-hook-is)) |
| `push-checks` | `pre-push` | A linked one that uses workkit ([below](#the-push-checks-op)) | `omega snapshot` |

- **One writer keeps both**, `src/lib/git-hook.js`, so the same rules hold:
  - a hook stands in the repo's own hooks folder. omega knows its own by the second line, heals an older text, and does not write a right one again;
  - a hook of the brand's own stays byte for byte as it is. A link to a missing file counts as one;
  - a brand that keeps its git hooks in a folder of its own gets none there (`core.hooksPath`, or the folder workkit saved in `workkit.hooksPath`). workkit's own folder is no such folder: its hooks run the repo's;
  - a brand inside another repo gets none, since that repo's hooks are not the brand's.
- **Where omega adds none**, one line says what to call in its place, until the brand's own hook names it:
  - `npx omega shrink` in the pre-commit hook, which stops the commit on exit code 2 ([the line to write](../shared/pictures.md#a-hook-of-your-own));
  - `npx omega snapshot` for each push.
- Verdicts: a hook is `created`, `healed`, `present`, `removed`, `absent` or `foreign`, the last where the brand has its own. Only `push-checks` takes one away.

## The `push-checks` op

- What a push of a linked brand sends, and what its check does with it: [deploys.md](../shared/deploys.md#the-push-checks-of-a-linked-brand). This op writes the two things that takes, through `src/lib/push-checks.js`:
  - the `pre-push` hook, by [the rules of both hooks](#the-two-git-hooks);
  - one entry under `hooks.beforeInstall` of `.workkit/settings.json`, known by what its command does: on the branch `omega-checks` it finds a commit's snapshot by its message and unpacks it.
    - Every other entry and key stays, a line of the brand's own that only names the branch included. Commit the file.
- Both are written in a brand that is linked, has a repo of its own and says `"enabled": true` in that settings file. In every other brand the op takes its own two away.
- Where omega adds no hook, the entry is written all the same, so a snapshot sent by hand is what the check takes.
- Verdicts: the entry's are the hook's but for `foreign`, or `invalid`.
- `invalid` is a settings file that does not read: no JSON, or `hooks.beforeInstall` no list. The op changes nothing then, the hook included, and warns until the file is mended.
- `omega i local` and `omega i live` run the same writer right after the flip, so a link brings both and registry versions take them away.

## Gotchas

- **Custom targets are checked BY DIR.** A `type: 'custom'` target maps to no framework, so
  `structure` reads the declaration's dir name and never counts it among the unmapped — one
  of only two manage ops that see custom targets at all ([config.md](../shared/config.md) § Custom targets).
- **A line `defaults` names is not an error, and the run is not warned.** The same value may be
  the owner's own pick, so the line stays until somebody deletes it.
- **`translation-sdk` never removes.** Turning translation off leaves the dep in place;
  uninstalling on a config flip is riskier than leaving it.
